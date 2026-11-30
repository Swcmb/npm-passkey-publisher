// SPDX-License-Identifier: GPL-3.0-or-later
import { createHash } from 'node:crypto';
import { createCandidateLedger, type FrozenCandidate } from './candidate.js';
import type { RouteContext, StageOperation, StageResult } from './commands.js';
import { EXIT_CODES } from './exit-codes.js';
import type { FsBoundary, PackBoundary, TarballInspectBoundary } from './preflight-boundaries.js';
import { containsSecret, redact } from './redact.js';
import {
  RegistryReadUnavailableError,
  StageActionUnavailableError,
  type RegistryBoundary,
  type StageApprovalRecord,
  type StageBoundary,
  type StageRecord,
  type StageWorkflowClock
} from './stage-boundaries.js';
import {
  BULK_APPROVAL_STATUS,
  runStageApproveWorkflow,
  runStageDownloadWorkflow,
  runStageInspectWorkflow,
  runStageListWorkflow,
  runStageRejectWorkflow,
  type StageApproveWorkflowRequest,
  type StageDownloadWorkflowRequest,
  type StageInspectWorkflowRequest,
  type StageListWorkflowRequest,
  type StageRejectWorkflowRequest,
  type StageWorkflowResult
} from './stage-workflow.js';

/**
 * C-11 synchronous CLI edge for `stage list|inspect|approve|reject`.
 *
 * The public CLI has NO native Stage/Registry executor. Read-facing boundaries
 * are recording stand-ins that never touch a real Stage; write-facing calls
 * (approve/reject) record the attempt and then trap it with
 * StageActionUnavailableError so no real npm Stage or Registry write is
 * possible. The frozen candidate used to bind the approval digest is built in
 * memory. Real evidence, confirmations and strict boundaries are supplied by
 * callers/tests through `deps.request`; this module cannot spawn npm or
 * contact a registry. npm-exec catalog stage entries stay unsupported.
 */

const RECORDING_PACKAGE_NAME = 'recording-only-package';
const RECORDING_PACKAGE_VERSION = '0.0.0-recording';
const RECORDING_REGISTRY_URL = 'https://registry.npmjs.org/';
const RECORDING_ACCOUNT = 'recording-account';
const RECORDING_NPM_VERSION = '11.19.1';
const RECORDING_MANIFEST_HASH = `sha256:${'0'.repeat(64)}`;
const RECORDING_PACKAGE_DIR = '/recording-only/pkg';
const RECORDING_ARTIFACT_DIR = '/recording-only/artifacts';

export interface ParsedStageArgs {
  operation: StageOperation;
  stageId?: string;
}

export interface EdgeFailure {
  exitCode: number;
  detail: string;
}

/** Caller/test override; the superset covers every stage workflow request. */
export interface StageRequestOverride {
  stageId?: string;
  listRequest?: { packageName?: string; account?: string };
  runId?: string;
  packageName?: string;
  packageVersion?: string;
  registryUrl?: string;
  account?: string;
  targetNpmVersion?: string;
  manifestHash?: string;
  candidate?: FrozenCandidate;
  approvedDigest?: string;
  expectedDistTag?: string;
  confirmations?: { approvalSummary?: boolean; rejectDestructive?: boolean };
  boundaries?: Partial<StageApproveWorkflowRequest['boundaries']>;
}

export interface StageEdgeDeps {
  /** Caller/test overrides for the pure stage-workflow request. */
  request?: StageRequestOverride;
  /** Recording log: no process, network, or host filesystem write is performed. */
  calls?: string[];
  /** Deterministic clock override for the in-memory candidate freeze. */
  now?: () => Date;
  /**
   * Explicit, opt-in real read-only Stage boundary for `list`/`inspect` only.
   * When supplied (behind NPM_PASSKEY_REAL_STAGE=1), the read workflows use it
   * instead of the recording stand-in. It is ignored by approve/reject, which
   * stay recording-only + trapping so no real write is ever reachable here.
   */
  stageBoundary?: StageBoundary;
  /** Evidence label for the `list`/`inspect` report; defaults to 'recording'. */
  executionMode?: 'recording' | 'real-local';
}

function failure(exitCode: number, detail: string): EdgeFailure {
  return { exitCode, detail: redact(detail) };
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clockFrom(deps: StageEdgeDeps): StageWorkflowClock {
  return deps.now === undefined
    ? { now: () => new Date('2026-01-01T00:00:00.000Z') }
    : { now: deps.now };
}

/**
 * A supplied real read boundary implies real-local evidence unless a caller
 * explicitly labels it 'recording' (used only by hermetic tests that inject a
 * strict fake). This keeps the rendered evidence honest by default.
 */
function resolveExecutionMode(deps: StageEdgeDeps): 'recording' | 'real-local' {
  if (deps.executionMode !== undefined) return deps.executionMode;
  return deps.stageBoundary === undefined ? 'recording' : 'real-local';
}

function inputFailure(deps: StageEdgeDeps, problem: EdgeFailure): RouteContext {
  return {
    stageInputsError: problem.detail,
    stageInputsExitCode: problem.exitCode,
    stageCalls: deps.calls ?? []
  };
}

function parseStageArgs(args: readonly string[], operation: StageOperation): ParsedStageArgs {
  const canonical = operation === 'list'
    ? args.length === 2 && args[0] === 'stage' && args[1] === 'list'
    : args.length === 3 && args[0] === 'stage' && args[1] === operation;
  const alias = operation !== 'list' && args.length === 2 && args[0] === operation;
  const stageId = operation === 'list'
    ? undefined
    : canonical ? args[2] : args[1];
  const shapeOk = operation === 'list' ? canonical : canonical || alias;
  const idOk = operation === 'list'
    || (typeof stageId === 'string' && stageId.trim().length > 0 && !['--help', '-h'].includes(stageId));
  if (!shapeOk || !idOk) {
    const usage = operation === 'list' ? 'stage list' : `stage ${operation} <id>`;
    throw new Error(`STAGE USAGE ERROR: expected ${usage} with exactly one non-empty Stage ID`);
  }
  return { operation, ...(stageId === undefined ? {} : { stageId }) };
}

type ParsedOrFailure =
  | { ok: true; parsed: ParsedStageArgs }
  | { ok: false; context: RouteContext };

function parseArgs(args: readonly string[], operation: StageOperation, deps: StageEdgeDeps): ParsedOrFailure {
  try {
    return { ok: true, parsed: parseStageArgs(args, operation) };
  } catch (error) {
    return { ok: false, context: inputFailure(deps, failure(EXIT_CODES.usageError, errorDetail(error))) };
  }
}

function scanForSecrets(fields: ReadonlyArray<readonly [string, unknown]>): EdgeFailure | undefined {
  for (const [field, value] of fields) {
    if (typeof value === 'string' && containsSecret(value)) {
      return failure(
        EXIT_CODES.policyBlock,
        `STAGE SECRET BOUNDARY: field=${field} contains a secret sentinel [REDACTED]`
      );
    }
  }
  return undefined;
}

function scanCandidate(candidate: FrozenCandidate | undefined): Array<readonly [string, unknown]> {
  if (candidate === undefined) return [];
  return [
    ['candidate.artifactPath', candidate.artifactPath],
    ['candidate.digest', candidate.digest],
    ['candidate.packageName', candidate.packageName],
    ['candidate.packageVersion', candidate.packageVersion],
    ['candidate.runId', candidate.runId],
    ...candidate.contents.map((value, index): readonly [string, unknown] => [`candidate.contents[${index}]`, value]),
    ...candidate.contentExclusions.map(
      (value, index): readonly [string, unknown] => [`candidate.contentExclusions[${index}].detail`, value.detail]
    )
  ];
}

interface RecordingFsBoundary extends FsBoundary {
  seed(path: string, bytes: Uint8Array): void;
}

function createRecordingFsBoundary(): RecordingFsBoundary {
  const files = new Map<string, Uint8Array>();
  return {
    seed(path: string, bytes: Uint8Array): void {
      files.set(path, bytes);
    },
    readFileText(path: string): string | undefined {
      const bytes = files.get(path);
      return bytes === undefined ? undefined : Buffer.from(bytes).toString('utf8');
    },
    readFileBytes(path: string): Uint8Array | undefined {
      return files.get(path);
    },
    sha256Hex(path: string): string | undefined {
      const bytes = files.get(path);
      return bytes === undefined ? undefined : createHash('sha256').update(bytes).digest('hex');
    },
    freezeFileBytes(sourcePath: string, targetPath: string): boolean {
      const bytes = files.get(sourcePath);
      if (bytes === undefined) return false;
      files.set(targetPath, bytes);
      return true;
    }
  };
}

function createRecordingPackBoundary(calls: string[]): PackBoundary {
  return {
    dryRun(): { fileList: readonly string[] } {
      calls.push('pack.dryRun');
      return { fileList: ['package.json', 'index.js'] };
    },
    pack(packageDir: string, artifactDir: string, artifactName: string): { artifactPath: string } {
      calls.push('pack.pack');
      return { artifactPath: `${artifactDir}/${artifactName}` };
    }
  };
}

function createRecordingInspectBoundary(calls: string[]): TarballInspectBoundary {
  return {
    listTarballEntries(): readonly string[] {
      calls.push('inspect.listTarballEntries');
      return ['package.json', 'index.js'];
    }
  };
}

function freezeRecordingCandidate(calls: string[], clock: StageWorkflowClock): { candidate: FrozenCandidate; fs: RecordingFsBoundary } {
  const fs = createRecordingFsBoundary();
  const artifactName = `${RECORDING_PACKAGE_NAME}-${RECORDING_PACKAGE_VERSION}.tgz`;
  const artifactPath = `${RECORDING_ARTIFACT_DIR}/${artifactName}`;
  fs.seed(artifactPath, Buffer.from('recording-only frozen candidate for stage lifecycle'));
  const frozen = createCandidateLedger().freeze({
    runId: 'run-stage-recording',
    packageDir: RECORDING_PACKAGE_DIR,
    packageName: RECORDING_PACKAGE_NAME,
    packageVersion: RECORDING_PACKAGE_VERSION,
    artifactDir: RECORDING_ARTIFACT_DIR,
    boundaries: {
      pack: createRecordingPackBoundary(calls),
      fs,
      inspect: createRecordingInspectBoundary(calls)
    },
    clock
  });
  if (!frozen.ok) throw new Error(frozen.error);
  return { candidate: frozen.candidate, fs };
}

/**
 * Read calls are recording stand-ins; every write call is recorded and then
 * trapped so no real npm Stage state can be changed.
 */
function createRecordingStageBoundary(calls: string[], readDigest?: string): StageBoundary {
  const trap = (name: string): never => {
    calls.push(name);
    throw new StageActionUnavailableError(
      `RECORDING ONLY: ${name} was intercepted by a trapping stand-in; no real npm Stage write was performed`
    );
  };
  return {
    publish: () => trap('stage.publish'),
    publishDirect: () => trap('stage.publishDirect'),
    list: () => {
      calls.push('stage.list');
      return [];
    },
    inspect: (stageId: string) => {
      calls.push('stage.inspect');
      return {
        stageId,
        packageName: RECORDING_PACKAGE_NAME,
        packageVersion: RECORDING_PACKAGE_VERSION
      };
    },
    download: (stageId: string) => {
      calls.push('stage.download');
      return {
        stageId,
        packageName: RECORDING_PACKAGE_NAME,
        packageVersion: RECORDING_PACKAGE_VERSION,
        filename: `${RECORDING_PACKAGE_NAME}-${RECORDING_PACKAGE_VERSION}.tgz`
      };
    },
    readArtifactDigest: () => {
      calls.push('stage.readArtifactDigest');
      if (readDigest === undefined) {
        throw new StageActionUnavailableError('RECORDING ONLY: staged-artifact read-back is unavailable');
      }
      return readDigest;
    },
    approve: () => trap('stage.approve'),
    reject: () => trap('stage.reject')
  };
}

function createTrappingRegistryBoundary(calls: string[]): RegistryBoundary {
  const trap = (name: string): never => {
    calls.push(name);
    throw new RegistryReadUnavailableError(
      `RECORDING ONLY: ${name} was intercepted by a trapping stand-in; no Registry read or write was performed`
    );
  };
  return {
    versionMetadata: () => trap('registry.versionMetadata'),
    tarballSha256: () => trap('registry.tarballSha256')
  };
}

function sanitizeRecords(records: readonly StageRecord[] | undefined): readonly StageRecord[] {
  return (records ?? []).map((record) => ({
    stageId: redact(record.stageId),
    packageName: redact(record.packageName),
    packageVersion: redact(record.packageVersion),
    ...(record.status === undefined ? {} : { status: redact(record.status) })
  }));
}

function sanitizeApprovalRecord(record: StageApprovalRecord | undefined): StageApprovalRecord | undefined {
  if (record === undefined) return undefined;
  return {
    packageName: redact(record.packageName),
    packageVersion: redact(record.packageVersion),
    stageId: redact(record.stageId),
    tarballHash: redact(record.tarballHash),
    targetAccount: redact(record.targetAccount),
    manifestHash: redact(record.manifestHash)
  };
}

function writeAttemptCount(calls: readonly string[], result: StageWorkflowResult): number {
  const trapped = calls.filter((call) => call === 'stage.approve' || call === 'stage.reject').length;
  if (trapped > 0) return trapped;
  return result.audit.some(
    (step) => step.step === 'STAGE_APPROVED' || step.step === 'STAGE_REJECTED'
  ) ? 1 : 0;
}

function buildStageReport(
  operation: StageOperation,
  result: StageWorkflowResult,
  calls: readonly string[],
  executionMode: 'recording' | 'real-local' = 'recording'
): StageResult {
  const approvalRecord = sanitizeApprovalRecord(result.approvalRecord);
  const isRealRead = executionMode === 'real-local'
    && (operation === 'list' || operation === 'inspect' || operation === 'download');
  const download = result.download === undefined
    ? undefined
    : {
        packageName: redact(result.download.packageName),
        packageVersion: redact(result.download.packageVersion),
        filename: redact(result.download.filename),
        ...(result.download.size === undefined ? {} : { size: result.download.size }),
        ...(result.download.integrity === undefined ? {} : { integrity: redact(result.download.integrity) }),
        ...(result.download.shasum === undefined ? {} : { shasum: redact(result.download.shasum) }),
        ...(result.download.entryCount === undefined ? {} : { entryCount: result.download.entryCount })
      };
  return {
    operation,
    state: result.state,
    exitCode: result.exitCode,
    message: result.message,
    executionMode,
    ...(result.stageId === undefined ? {} : { stageId: redact(result.stageId) }),
    ...(approvalRecord === undefined ? {} : { approvalRecord }),
    records: sanitizeRecords(result.records),
    ...(download === undefined ? {} : { download }),
    audit: result.audit.map((step) => ({ step: step.step, detail: redact(step.detail) })),
    writeAttempts: writeAttemptCount(calls, result),
    realWrite: 'NONE',
    manualGate: 'PENDING',
    bulkApproval: BULK_APPROVAL_STATUS,
    note: isRealRead
      ? 'real-local read-only npm Stage boundary: stage list/view/download ran as a real local npm process via the opt-in PTY runner; no Registry-authenticated or passkey ceremony; writes remain a manual gate through `auth challenge --`'
      : 'recording-only stand-in: no real npm Stage command, Registry write, or native Stage capability; per-ID confirmation gates and digest binding preserved; injected strict boundaries are test-only'
  };
}

export function createStageListRouteContext(args: readonly string[], deps: StageEdgeDeps = {}): RouteContext {
  const parsedResult = parseArgs(args, 'list', deps);
  if (!parsedResult.ok) return parsedResult.context;
  const override = deps.request ?? {};
  const secretFailure = scanForSecrets([
    ['listRequest.packageName', override.listRequest?.packageName],
    ['listRequest.account', override.listRequest?.account]
  ]);
  if (secretFailure !== undefined) return inputFailure(deps, secretFailure);

  const calls = deps.calls ?? [];
  const stageBoundary = deps.stageBoundary ?? createRecordingStageBoundary(calls);
  const request: StageListWorkflowRequest = {
    ...(override.listRequest === undefined ? {} : { listRequest: override.listRequest }),
    boundaries: {
      stage: stageBoundary,
      clock: clockFrom(deps),
      ...(override.boundaries ?? {})
    }
  };
  let result: StageWorkflowResult;
  try {
    result = runStageListWorkflow(request);
  } catch (error) {
    return inputFailure(deps, failure(EXIT_CODES.operationalFailure, errorDetail(error)));
  }
  return {
    stageResult: buildStageReport('list', result, calls, resolveExecutionMode(deps)),
    stageCalls: calls
  };
}

export function createStageInspectRouteContext(args: readonly string[], deps: StageEdgeDeps = {}): RouteContext {
  const parsedResult = parseArgs(args, 'inspect', deps);
  if (!parsedResult.ok) return parsedResult.context;
  const parsed = parsedResult.parsed;
  const override = deps.request ?? {};
  const stageId = override.stageId ?? parsed.stageId;
  const secretFailure = scanForSecrets([
    ['stageId', parsed.stageId],
    ['request.stageId', override.stageId]
  ]);
  if (secretFailure !== undefined) return inputFailure(deps, secretFailure);

  const calls = deps.calls ?? [];
  const stageBoundary = deps.stageBoundary ?? createRecordingStageBoundary(calls);
  const request: StageInspectWorkflowRequest = {
    stageId: stageId as string,
    boundaries: {
      stage: stageBoundary,
      clock: clockFrom(deps),
      ...(override.boundaries ?? {})
    }
  };
  let result: StageWorkflowResult;
  try {
    result = runStageInspectWorkflow(request);
  } catch (error) {
    return inputFailure(deps, failure(EXIT_CODES.operationalFailure, errorDetail(error)));
  }
  return {
    stageResult: buildStageReport('inspect', result, calls, resolveExecutionMode(deps)),
    stageCalls: calls
  };
}

export function createStageDownloadRouteContext(args: readonly string[], deps: StageEdgeDeps = {}): RouteContext {
  const parsedResult = parseArgs(args, 'download', deps);
  if (!parsedResult.ok) return parsedResult.context;
  const parsed = parsedResult.parsed;
  const override = deps.request ?? {};
  const stageId = override.stageId ?? parsed.stageId;
  const secretFailure = scanForSecrets([
    ['stageId', parsed.stageId],
    ['request.stageId', override.stageId]
  ]);
  if (secretFailure !== undefined) return inputFailure(deps, secretFailure);

  const calls = deps.calls ?? [];
  const stageBoundary = deps.stageBoundary ?? createRecordingStageBoundary(calls);
  const request: StageDownloadWorkflowRequest = {
    stageId: stageId as string,
    boundaries: {
      stage: stageBoundary,
      clock: clockFrom(deps),
      ...(override.boundaries ?? {})
    }
  };
  let result: StageWorkflowResult;
  try {
    result = runStageDownloadWorkflow(request);
  } catch (error) {
    return inputFailure(deps, failure(EXIT_CODES.operationalFailure, errorDetail(error)));
  }
  return {
    stageResult: buildStageReport('download', result, calls, resolveExecutionMode(deps)),
    stageCalls: calls
  };
}

export function createStageApproveRouteContext(args: readonly string[], deps: StageEdgeDeps = {}): RouteContext {
  const parsedResult = parseArgs(args, 'approve', deps);
  if (!parsedResult.ok) return parsedResult.context;
  const parsed = parsedResult.parsed;
  const override = deps.request ?? {};
  const stageId = override.stageId ?? parsed.stageId;
  const secretFailure = scanForSecrets([
    ['stageId', parsed.stageId],
    ['request.stageId', override.stageId],
    ['runId', override.runId],
    ['packageName', override.packageName],
    ['packageVersion', override.packageVersion],
    ['registryUrl', override.registryUrl],
    ['account', override.account],
    ['targetNpmVersion', override.targetNpmVersion],
    ['manifestHash', override.manifestHash],
    ['approvedDigest', override.approvedDigest],
    ['expectedDistTag', override.expectedDistTag],
    ...scanCandidate(override.candidate)
  ]);
  if (secretFailure !== undefined) return inputFailure(deps, secretFailure);

  const calls = deps.calls ?? [];
  const clock = clockFrom(deps);
  let candidate: FrozenCandidate;
  let fs: FsBoundary;
  if (override.candidate !== undefined) {
    candidate = override.candidate;
    fs = override.boundaries?.fs ?? createRecordingFsBoundary();
  } else {
    const frozen = freezeRecordingCandidate(calls, clock);
    candidate = frozen.candidate;
    fs = frozen.fs;
  }
  const defaults: StageApproveWorkflowRequest = {
    runId: 'run-stage-approve-recording',
    packageName: RECORDING_PACKAGE_NAME,
    packageVersion: RECORDING_PACKAGE_VERSION,
    registryUrl: RECORDING_REGISTRY_URL,
    account: RECORDING_ACCOUNT,
    targetNpmVersion: RECORDING_NPM_VERSION,
    manifestHash: RECORDING_MANIFEST_HASH,
    candidate,
    approvedDigest: override.approvedDigest ?? candidate.digest,
    stageId: stageId as string,
    boundaries: {
      stage: createRecordingStageBoundary(calls, candidate.digest),
      registry: createTrappingRegistryBoundary(calls),
      fs,
      clock
    },
    confirmations: {}
  };
  const request: StageApproveWorkflowRequest = {
    ...defaults,
    ...override,
    stageId: stageId as string,
    confirmations: override.confirmations as StageApproveWorkflowRequest['confirmations'],
    boundaries: { ...defaults.boundaries, ...(override.boundaries ?? {}) }
  };
  let result: StageWorkflowResult;
  try {
    result = runStageApproveWorkflow(request);
  } catch (error) {
    return inputFailure(deps, failure(EXIT_CODES.operationalFailure, errorDetail(error)));
  }
  return { stageResult: buildStageReport('approve', result, calls), stageCalls: calls };
}

export function createStageRejectRouteContext(args: readonly string[], deps: StageEdgeDeps = {}): RouteContext {
  const parsedResult = parseArgs(args, 'reject', deps);
  if (!parsedResult.ok) return parsedResult.context;
  const parsed = parsedResult.parsed;
  const override = deps.request ?? {};
  const stageId = override.stageId ?? parsed.stageId;
  const secretFailure = scanForSecrets([
    ['stageId', parsed.stageId],
    ['request.stageId', override.stageId]
  ]);
  if (secretFailure !== undefined) return inputFailure(deps, secretFailure);

  const calls = deps.calls ?? [];
  const defaults: StageRejectWorkflowRequest = {
    stageId: stageId as string,
    confirmations: {},
    boundaries: {
      stage: createRecordingStageBoundary(calls),
      clock: clockFrom(deps)
    }
  };
  const request: StageRejectWorkflowRequest = {
    ...defaults,
    ...override,
    stageId: stageId as string,
    confirmations: override.confirmations as StageRejectWorkflowRequest['confirmations'],
    boundaries: { ...defaults.boundaries, ...(override.boundaries ?? {}) }
  };
  let result: StageWorkflowResult;
  try {
    result = runStageRejectWorkflow(request);
  } catch (error) {
    return inputFailure(deps, failure(EXIT_CODES.operationalFailure, errorDetail(error)));
  }
  return { stageResult: buildStageReport('reject', result, calls), stageCalls: calls };
}
