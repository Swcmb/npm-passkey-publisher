// SPDX-License-Identifier: GPL-3.0-or-later
import { createHash } from 'node:crypto';
import { createCandidateLedger, type FrozenCandidate } from './candidate.js';
import type { PublishReport, RouteContext } from './commands.js';
import { EXIT_CODES } from './exit-codes.js';
import type { PublishPathEvidence } from './evidence-gate.js';
import type { FsBoundary, PackBoundary, TarballInspectBoundary } from './preflight-boundaries.js';
import { containsSecret, redact } from './redact.js';
import {
  RegistryReadUnavailableError,
  StageActionUnavailableError,
  type RegistryBoundary,
  type StageApprovalRecord,
  type StageBoundary,
  type StageWorkflowClock
} from './stage-boundaries.js';
import {
  runStagePublishWorkflow,
  type StagePublishWorkflowRequest,
  type StageWorkflowResultState
} from './stage-workflow.js';

/**
 * C-10 synchronous CLI edge for `publish bootstrap|stage|direct <dir>`.
 *
 * The public CLI has NO native Stage/Registry executor: every write-facing
 * boundary here is a recording stand-in that traps the call and reports an
 * unresolved outcome. The frozen candidate is built in memory (no npm pack,
 * no host filesystem write) so the real digest-binding code still runs. Real
 * evidence, confirmations and strict boundaries are injected by callers/tests
 * through `deps.request`; nothing in this module can spawn npm or contact a
 * registry. The npm-exec catalog entries for stage/publish stay unsupported.
 */

export type PublishMode = 'bootstrap' | 'stage' | 'direct';

export interface ParsedPublishArgs {
  mode: PublishMode;
  packageDir: string;
}

const PUBLISH_MODES: readonly PublishMode[] = Object.freeze(['bootstrap', 'stage', 'direct']);

export function parsePublishArgs(args: readonly string[]): ParsedPublishArgs {
  const mode = args[1];
  const packageDir = args[2];
  if (
    args.length !== 3 ||
    args[0] !== 'publish' ||
    !PUBLISH_MODES.includes(mode as PublishMode) ||
    typeof packageDir !== 'string' ||
    packageDir.trim().length === 0 ||
    ['--help', '-h'].includes(packageDir)
  ) {
    throw new Error('PUBLISH USAGE ERROR: expected publish <bootstrap|stage|direct> <dir> with a non-empty package directory');
  }
  return { mode: mode as PublishMode, packageDir };
}

/** Contract fixture ONLY: it mirrors the evidence-gate shape and is not real upstream proof. */
export const RECORDING_PUBLISH_PATH_EVIDENCE: readonly PublishPathEvidence[] = Object.freeze([{
  npmVersion: '11.19.1',
  registryKind: 'official',
  noRepackProven: true,
  registryReadBackProven: true,
  evidenceSource: '(npm 11.19.1 docs) https://docs.npmjs.com/cli/v11/commands/npm-stage',
  testRecord: 'recording-only contract fixture for the CLI boundary; no native npm publish capability was proven here'
}]);

/** Caller/test override: boundaries can be supplied one field at a time. */
export type PublishRequestOverride = Partial<Omit<StagePublishWorkflowRequest, 'boundaries'>> & {
  boundaries?: Partial<StagePublishWorkflowRequest['boundaries']>;
};

export interface PublishEdgeDeps {
  /** Caller/test overrides for the pure stage-workflow request. */
  request?: PublishRequestOverride;
  /** Recording log: no process, network, or host filesystem write is performed. */
  calls?: string[];
  /** Deterministic clock override for the in-memory candidate freeze. */
  now?: () => Date;
}

interface EdgeFailure {
  exitCode: number;
  detail: string;
}

function failure(exitCode: number, detail: string): EdgeFailure {
  return { exitCode, detail: redact(detail) };
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface RecordingFsBoundary extends FsBoundary {
  calls: string[];
  seed(path: string, bytes: Uint8Array): void;
}

function createRecordingFsBoundary(): RecordingFsBoundary {
  const files = new Map<string, Uint8Array>();
  const calls: string[] = [];
  return {
    calls,
    seed(path: string, bytes: Uint8Array): void {
      files.set(path, bytes);
    },
    readFileText(path: string): string | undefined {
      calls.push('fs.readFileText');
      const bytes = files.get(path);
      return bytes === undefined ? undefined : Buffer.from(bytes).toString('utf8');
    },
    readFileBytes(path: string): Uint8Array | undefined {
      calls.push('fs.readFileBytes');
      return files.get(path);
    },
    sha256Hex(path: string): string | undefined {
      calls.push('fs.sha256Hex');
      const bytes = files.get(path);
      return bytes === undefined ? undefined : createHash('sha256').update(bytes).digest('hex');
    },
    freezeFileBytes(sourcePath: string, targetPath: string): boolean {
      calls.push('fs.freezeFileBytes');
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

/** Write-facing stand-in: records the attempt and refuses to perform a real write. */
function createTrappingStageBoundary(calls: string[]): StageBoundary {
  const trap = (name: string): never => {
    calls.push(name);
    throw new StageActionUnavailableError(
      `RECORDING ONLY: ${name} was intercepted by a trapping stand-in; no real npm write was performed`
    );
  };
  return {
    publish: () => trap('stage.publish'),
    publishDirect: () => trap('stage.publishDirect'),
    list: () => trap('stage.list'),
    inspect: () => trap('stage.inspect'),
    download: () => trap('stage.download'),
    readArtifactDigest: () => trap('stage.readArtifactDigest'),
    approve: () => trap('stage.approve'),
    reject: () => trap('stage.reject')
  };
}

/** Registry stand-in: a read is recorded and then reported unavailable. */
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

function scanRequestForSecrets(request: StagePublishWorkflowRequest, packageDir: string): EdgeFailure | undefined {
  const scalars: Array<[string, unknown]> = [
    ['packageDir', packageDir],
    ['runId', request.runId],
    ['packageName', request.packageName],
    ['packageVersion', request.packageVersion],
    ['registryUrl', request.registryUrl],
    ['account', request.account],
    ['targetNpmVersion', request.targetNpmVersion],
    ['manifestHash', request.manifestHash],
    ['approvedDigest', request.approvedDigest],
    ['path', request.path]
  ];
  const candidate = request.candidate as FrozenCandidate | undefined;
  if (candidate !== undefined) {
    scalars.push(
      ['candidate.artifactPath', candidate.artifactPath],
      ['candidate.digest', candidate.digest],
      ['candidate.packageName', candidate.packageName],
      ['candidate.packageVersion', candidate.packageVersion],
      ['candidate.runId', candidate.runId],
      ...candidate.contents.map((value, index): [string, unknown] => [`candidate.contents[${index}]`, value]),
      ...candidate.contentExclusions.map((value, index): [string, unknown] => [`candidate.contentExclusions[${index}].detail`, value.detail])
    );
  }
  for (const [index, evidence] of (request.publishPathEvidence ?? []).entries()) {
    scalars.push(
      [`publishPathEvidence[${index}].npmVersion`, evidence?.npmVersion],
      [`publishPathEvidence[${index}].registryKind`, evidence?.registryKind],
      [`publishPathEvidence[${index}].evidenceSource`, evidence?.evidenceSource],
      [`publishPathEvidence[${index}].testRecord`, evidence?.testRecord]
    );
  }
  for (const [index, evidence] of (request.placeholderEvidence ?? []).entries()) {
    scalars.push(
      [`placeholderEvidence[${index}].npmVersion`, evidence?.npmVersion],
      [`placeholderEvidence[${index}].evidenceSource`, evidence?.evidenceSource],
      [`placeholderEvidence[${index}].testRecord`, evidence?.testRecord],
      [`placeholderEvidence[${index}].consequence`, evidence?.consequence]
    );
  }
  for (const [field, value] of scalars) {
    if (typeof value === 'string' && containsSecret(value)) {
      return failure(EXIT_CODES.policyBlock, `PUBLISH SECRET BOUNDARY: field=${field} contains a secret sentinel [REDACTED]`);
    }
  }
  return undefined;
}

function writeAttemptCount(
  calls: readonly string[],
  audit: readonly { step: string }[]
): number {
  const recorded = calls.filter((call) => call === 'stage.publish' || call === 'stage.publishDirect').length;
  if (recorded > 0) return recorded;
  return audit.some((item) => item.step === 'WRITE_EXECUTED') ? 1 : 0;
}

export function createPublishRouteContext(
  args: readonly string[],
  deps: PublishEdgeDeps = {}
): RouteContext {
  let parsed: ParsedPublishArgs;
  try {
    parsed = parsePublishArgs(args);
  } catch (error) {
    return {
      publishInputsError: error instanceof Error ? error.message : String(error),
      publishInputsExitCode: EXIT_CODES.usageError,
      publishCalls: []
    };
  }
  if (containsSecret(parsed.packageDir)) {
    return {
      publishInputsError: 'PUBLISH SECRET BOUNDARY: package directory contains a secret sentinel [REDACTED]',
      publishInputsExitCode: EXIT_CODES.policyBlock,
      publishCalls: []
    };
  }

  const calls = deps.calls ?? [];
  const override = deps.request ?? {};
  const fs = createRecordingFsBoundary();
  const clock: StageWorkflowClock = deps.now === undefined
    ? { now: () => new Date('2026-01-01T00:00:00.000Z') }
    : { now: deps.now };
  const runId = `run-publish-${parsed.mode}`;
  const packageName = 'recording-only-package';
  const packageVersion = '0.0.0-recording';
  const artifactDir = '/recording-only/artifacts';

  // An injected candidate means the caller owns the whole boundary set; skip the
  // in-memory fixture so the recording log only shows real workflow calls.
  let candidate: FrozenCandidate;
  if (override.candidate !== undefined) {
    candidate = override.candidate;
  } else {
    const artifactName = `${packageName}-${packageVersion}.tgz`;
    const artifactPath = `${artifactDir}/${artifactName}`;
    fs.seed(artifactPath, Buffer.from(`recording-only frozen candidate: ${runId}`));
    const frozen = createCandidateLedger().freeze({
      runId,
      packageDir: parsed.packageDir,
      packageName,
      packageVersion,
      artifactDir,
      boundaries: {
        pack: createRecordingPackBoundary(calls),
        fs,
        inspect: createRecordingInspectBoundary(calls)
      },
      clock
    });
    if (!frozen.ok) {
      return {
        publishInputsError: frozen.error,
        publishInputsExitCode: frozen.exitCode,
        publishCalls: calls
      };
    }
    candidate = frozen.candidate;
  }

  const defaults: StagePublishWorkflowRequest = {
    runId,
    packageName,
    packageVersion,
    registryUrl: 'https://registry.npmjs.org/',
    account: 'recording-account',
    targetNpmVersion: '11.19.1',
    manifestHash: `sha256:${'0'.repeat(64)}`,
    candidate,
    approvedDigest: override.approvedDigest ?? candidate.digest,
    boundaries: {
      stage: createTrappingStageBoundary(calls),
      registry: createTrappingRegistryBoundary(calls),
      fs,
      clock
    },
    path: parsed.mode === 'direct' ? 'direct-first' : 'stage-first',
    // Without durable Stage state the public CLI treats each stage publish as
    // a potential FIRST Stage write: no placeholder write before verification.
    firstStagePublish: parsed.mode !== 'direct',
    publishPathEvidence: RECORDING_PUBLISH_PATH_EVIDENCE,
    placeholderEvidence: [],
    confirmations: {}
  };
  const request: StagePublishWorkflowRequest = {
    ...defaults,
    ...override,
    boundaries: { ...defaults.boundaries, ...(override.boundaries ?? {}) }
  };

  const secretFailure = scanRequestForSecrets(request, parsed.packageDir);
  if (secretFailure !== undefined) {
    return {
      publishInputsError: secretFailure.detail,
      publishInputsExitCode: secretFailure.exitCode,
      publishCalls: calls
    };
  }

  let result: ReturnType<typeof runStagePublishWorkflow>;
  try {
    result = runStagePublishWorkflow(request);
  } catch (error) {
    return {
      publishInputsError: failure(EXIT_CODES.operationalFailure, errorDetail(error)).detail,
      publishInputsExitCode: EXIT_CODES.operationalFailure,
      publishCalls: calls
    };
  }

  const report: PublishReport = {
    mode: parsed.mode,
    state: result.state as StageWorkflowResultState,
    exitCode: result.exitCode,
    message: result.message,
    ...(result.stageId === undefined ? {} : { stageId: result.stageId }),
    ...(result.approvalRecord === undefined ? {} : { approvalRecord: result.approvalRecord as StageApprovalRecord }),
    audit: result.audit,
    writeAttempts: writeAttemptCount(calls, result.audit),
    realWrite: 'NONE',
    manualGate: 'PENDING',
    note: 'recording-only stand-in: no real npm publish, Registry write, or native Stage capability; frozen-candidate digest binding and post-write read-back semantics preserved'
  };
  return { publishResult: report, publishCalls: calls };
}
