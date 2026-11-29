// SPDX-License-Identifier: GPL-3.0-or-later
import type { RouteContext, TrustOperation, TrustResult } from './commands.js';
import { EXIT_CODES } from './exit-codes.js';
import { containsSecret, redact } from './redact.js';
import {
  TrustActionUnavailableError,
  type RepositoryWorkflowIdentity,
  type TrustBoundary,
  type TrustEntry,
  type TrustPreflightRecord,
  type TrustWorkflowClock,
  type WritePermission
} from './trust-boundaries.js';
import type { TrustDeadlineEvidence } from './trust-evidence.js';
import {
  runTrustApplyWorkflow,
  runTrustListWorkflow,
  runTrustRevokeWorkflow,
  runTrustVerifyWorkflow,
  type TrustApplyWorkflowRequest,
  type TrustListWorkflowRequest,
  type TrustRevokeWorkflowRequest,
  type TrustVerifyWorkflowRequest,
  type TrustWorkflowResult
} from './trust-workflow.js';

/**
 * C-12 synchronous CLI edge for `trust apply|list|verify|revoke`.
 *
 * The public CLI has NO native trust executor. Read-facing queries (npm version,
 * package existence, 2FA, write permission, identity, capability, discovery and
 * verification) are recording stand-ins that never touch a real registry or
 * account; write-facing calls (apply/revoke) record the attempt and then trap it
 * with TrustActionUnavailableError so no real npm trust write is possible.
 * Stage-only is the default permission model and `--allow-publish` is never
 * generated. Real evidence, confirmations and strict boundaries are supplied by
 * callers/tests through `deps.request`; this module cannot spawn npm or contact
 * a registry. npm-exec catalog trust entries stay unsupported.
 */

const RECORDING_ACCOUNT = 'recording-account';
const RECORDING_NPM_VERSION = '11.19.1';
const RECORDING_REPOSITORY = 'recording-org/recording-repo';
const RECORDING_WORKFLOW = 'recording-workflow.yml';

export interface ParsedTrustArgs {
  operation: TrustOperation;
  packageName?: string;
}

export interface EdgeFailure {
  exitCode: number;
  detail: string;
}

/** Caller/test override; the superset covers every trust workflow request. */
export interface TrustRequestOverride {
  packageName?: string;
  account?: string;
  repository?: string;
  workflow?: string;
  trustPermission?: string;
  confirmations?: { stageOnlyTrust?: boolean; revokeDestructive?: boolean };
  deadlineEvidence?: readonly TrustDeadlineEvidence[];
  requestDeadlineDisplay?: boolean;
  boundaries?: Partial<{ trust: TrustBoundary; clock: TrustWorkflowClock }>;
}

export interface TrustEdgeDeps {
  /** Caller/test overrides for the pure trust-workflow request. */
  request?: TrustRequestOverride;
  /** Recording log: no process, network, or host filesystem write is performed. */
  calls?: string[];
  /** Deterministic clock override for the pure workflows. */
  now?: () => Date;
}

function failure(exitCode: number, detail: string): EdgeFailure {
  return { exitCode, detail: redact(detail) };
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clockFrom(deps: TrustEdgeDeps): TrustWorkflowClock {
  return deps.now === undefined
    ? { now: () => new Date('2026-01-01T00:00:00.000Z') }
    : { now: deps.now };
}

function inputFailure(deps: TrustEdgeDeps, problem: EdgeFailure): RouteContext {
  return {
    trustInputsError: problem.detail,
    trustInputsExitCode: problem.exitCode,
    trustCalls: deps.calls ?? []
  };
}

function parseTrustArgs(args: readonly string[], operation: TrustOperation): ParsedTrustArgs {
  if (operation === 'list') {
    const canonical = args.length === 2 && args[0] === 'trust' && args[1] === 'list';
    const alias = args.length === 1 && args[0] === 'list';
    if (!canonical && !alias) {
      throw new Error('TRUST USAGE ERROR: expected trust list with no additional arguments');
    }
    return { operation };
  }
  const canonical = args.length === 3 && args[0] === 'trust' && args[1] === operation;
  const alias = args.length === 2 && args[0] === operation;
  const packageName = canonical ? args[2] : args[1];
  const idOk = typeof packageName === 'string'
    && packageName.trim().length > 0
    && !['--help', '-h'].includes(packageName);
  if (!(canonical || alias) || !idOk) {
    throw new Error(`TRUST USAGE ERROR: expected trust ${operation} <package> with exactly one non-empty package name`);
  }
  return { operation, packageName };
}

type ParsedOrFailure =
  | { ok: true; parsed: ParsedTrustArgs }
  | { ok: false; context: RouteContext };

function parseArgs(args: readonly string[], operation: TrustOperation, deps: TrustEdgeDeps): ParsedOrFailure {
  try {
    return { ok: true, parsed: parseTrustArgs(args, operation) };
  } catch (error) {
    return { ok: false, context: inputFailure(deps, failure(EXIT_CODES.usageError, errorDetail(error))) };
  }
}

function scanForSecrets(fields: ReadonlyArray<readonly [string, unknown]>): EdgeFailure | undefined {
  for (const [field, value] of fields) {
    if (typeof value === 'string' && containsSecret(value)) {
      return failure(
        EXIT_CODES.policyBlock,
        `TRUST SECRET BOUNDARY: field=${field} contains a secret sentinel [REDACTED]`
      );
    }
  }
  return undefined;
}

/**
 * Read-facing queries are recording stand-ins; write calls (apply/revoke) are
 * recorded and then trapped so no real npm trust mutation can occur.
 */
function createRecordingTrustBoundary(calls: string[]): TrustBoundary {
  const trap = (name: string): never => {
    calls.push(name);
    throw new TrustActionUnavailableError(
      `RECORDING ONLY: ${name} was intercepted by a trapping stand-in; no real npm trust write was performed`
    );
  };
  return {
    listTrustEntries: () => {
      calls.push('trust.listTrustEntries');
      return [];
    },
    verifyTrust: (request) => {
      calls.push('trust.verifyTrust');
      return { packageName: request.packageName, shapeValid: true, entries: [] };
    },
    npmVersion: (): string => {
      calls.push('trust.npmVersion');
      return RECORDING_NPM_VERSION;
    },
    packageExists: (): boolean => {
      calls.push('trust.packageExists');
      return true;
    },
    twoFactorEnabled: (): boolean => {
      calls.push('trust.twoFactorEnabled');
      return true;
    },
    writePermission: (): WritePermission => {
      calls.push('trust.writePermission');
      return 'read-write';
    },
    repositoryWorkflowIdentity: (): RepositoryWorkflowIdentity => {
      calls.push('trust.repositoryWorkflowIdentity');
      return { repository: RECORDING_REPOSITORY, workflow: RECORDING_WORKFLOW };
    },
    cliTrustCapability: () => {
      calls.push('trust.cliTrustCapability');
      return { supported: true, detail: 'recording-only stand-in' };
    },
    siteTrustCapability: () => {
      calls.push('trust.siteTrustCapability');
      return { supported: true, detail: 'recording-only stand-in' };
    },
    applyTrust: () => trap('trust.applyTrust'),
    revokeTrust: () => trap('trust.revokeTrust')
  };
}

function sanitizeEntries(entries: readonly TrustEntry[] | undefined): readonly TrustEntry[] {
  return (entries ?? []).map((entry) => ({
    packageName: redact(entry.packageName),
    ...(entry.repository === undefined ? {} : { repository: redact(entry.repository) }),
    ...(entry.workflow === undefined ? {} : { workflow: redact(entry.workflow) }),
    ...(entry.environment === undefined ? {} : { environment: redact(entry.environment) }),
    ...(entry.entryId === undefined ? {} : { entryId: redact(entry.entryId) })
  }));
}

function sanitizeVerified(record: TrustPreflightRecord | undefined): TrustPreflightRecord | undefined {
  if (record === undefined) return undefined;
  return {
    npmVersion: redact(record.npmVersion),
    packageExists: record.packageExists,
    twoFactorEnabled: record.twoFactorEnabled,
    writePermission: record.writePermission,
    repository: redact(record.repository),
    workflow: redact(record.workflow),
    existingEntryCount: record.existingEntryCount,
    cliTrustSupported: record.cliTrustSupported,
    siteTrustSupported: record.siteTrustSupported
  };
}

function writeAttemptCount(calls: readonly string[], result: TrustWorkflowResult): number {
  const trapped = calls.filter((call) => call === 'trust.applyTrust' || call === 'trust.revokeTrust').length;
  if (trapped > 0) return trapped;
  return result.audit.some((step) => step.step === 'mutation:outcome') ? 1 : 0;
}

function buildTrustReport(
  operation: TrustOperation,
  result: TrustWorkflowResult,
  calls: readonly string[]
): TrustResult {
  const verified = sanitizeVerified(result.verified);
  return {
    operation,
    state: result.state,
    exitCode: result.exitCode,
    message: result.message,
    entries: sanitizeEntries(result.entries),
    findings: (result.findings ?? []).map((finding) => redact(finding)),
    mutationBlocked: result.mutationBlocked === true,
    ...(result.generatedArguments === undefined ? {} : { generatedArguments: result.generatedArguments.map((a) => redact(a)) }),
    ...(verified === undefined ? {} : { verified }),
    ...(result.deadline === undefined ? {} : {
      deadline: {
        text: redact(result.deadline.text),
        evidenceSource: redact(result.deadline.evidenceSource),
        npmVersion: redact(result.deadline.npmVersion)
      }
    }),
    writeAttempts: writeAttemptCount(calls, result),
    realWrite: 'NONE',
    manualGate: 'PENDING',
    note: 'recording-only stand-in: no real npm trust command, Registry write, or native Trust capability; stage-only default with no --allow-publish generation; per-package and destructive confirmation gates preserved; injected strict boundaries are test-only'
  };
}

export function createTrustListRouteContext(args: readonly string[], deps: TrustEdgeDeps = {}): RouteContext {
  const parsedResult = parseArgs(args, 'list', deps);
  if (!parsedResult.ok) return parsedResult.context;
  const override = deps.request ?? {};
  const secretFailure = scanForSecrets([
    ['account', override.account],
    ['packageName', override.packageName]
  ]);
  if (secretFailure !== undefined) return inputFailure(deps, secretFailure);

  const calls = deps.calls ?? [];
  const request: TrustListWorkflowRequest = {
    account: override.account ?? RECORDING_ACCOUNT,
    ...(override.packageName === undefined ? {} : { packageName: override.packageName }),
    boundaries: {
      trust: createRecordingTrustBoundary(calls),
      clock: clockFrom(deps),
      ...(override.boundaries ?? {})
    }
  };
  let result: TrustWorkflowResult;
  try {
    result = runTrustListWorkflow(request);
  } catch (error) {
    return inputFailure(deps, failure(EXIT_CODES.operationalFailure, errorDetail(error)));
  }
  return { trustResult: buildTrustReport('list', result, calls), trustCalls: calls };
}

/**
 * Retained only for the internal pure trust-verify workflow: this context and
 * the 'verify' trust operation are not reachable from the public CLI, which
 * routes `trust verify` to the real `trust list` boundary in commands.ts.
 */
export function createTrustVerifyRouteContext(args: readonly string[], deps: TrustEdgeDeps = {}): RouteContext {
  const parsedResult = parseArgs(args, 'verify', deps);
  if (!parsedResult.ok) return parsedResult.context;
  const parsed = parsedResult.parsed;
  const override = deps.request ?? {};
  const packageName = override.packageName ?? parsed.packageName;
  const secretFailure = scanForSecrets([
    ['packageName', parsed.packageName],
    ['request.packageName', override.packageName],
    ['account', override.account]
  ]);
  if (secretFailure !== undefined) return inputFailure(deps, secretFailure);

  const calls = deps.calls ?? [];
  const request: TrustVerifyWorkflowRequest = {
    packageName: packageName as string,
    account: override.account ?? RECORDING_ACCOUNT,
    boundaries: {
      trust: createRecordingTrustBoundary(calls),
      clock: clockFrom(deps),
      ...(override.boundaries ?? {})
    }
  };
  let result: TrustWorkflowResult;
  try {
    result = runTrustVerifyWorkflow(request);
  } catch (error) {
    return inputFailure(deps, failure(EXIT_CODES.operationalFailure, errorDetail(error)));
  }
  return { trustResult: buildTrustReport('verify', result, calls), trustCalls: calls };
}

export function createTrustApplyRouteContext(args: readonly string[], deps: TrustEdgeDeps = {}): RouteContext {
  const parsedResult = parseArgs(args, 'apply', deps);
  if (!parsedResult.ok) return parsedResult.context;
  const parsed = parsedResult.parsed;
  const override = deps.request ?? {};
  const packageName = override.packageName ?? parsed.packageName;
  const secretFailure = scanForSecrets([
    ['packageName', parsed.packageName],
    ['request.packageName', override.packageName],
    ['account', override.account],
    ['repository', override.repository],
    ['workflow', override.workflow]
  ]);
  if (secretFailure !== undefined) return inputFailure(deps, secretFailure);

  const calls = deps.calls ?? [];
  const defaults: TrustApplyWorkflowRequest = {
    packageName: packageName as string,
    account: override.account ?? RECORDING_ACCOUNT,
    repository: override.repository ?? RECORDING_REPOSITORY,
    workflow: override.workflow ?? RECORDING_WORKFLOW,
    // Stage-only is the product default, but an explicit stageOnlyTrust
    // confirmation is still required before any write (default confirmations {}).
    trustPermission: override.trustPermission ?? 'stage-only',
    confirmations: {},
    boundaries: {
      trust: createRecordingTrustBoundary(calls),
      clock: clockFrom(deps)
    }
  };
  const request: TrustApplyWorkflowRequest = {
    ...defaults,
    ...override,
    packageName: packageName as string,
    confirmations: override.confirmations as TrustApplyWorkflowRequest['confirmations'],
    boundaries: { ...defaults.boundaries, ...(override.boundaries ?? {}) }
  };
  let result: TrustWorkflowResult;
  try {
    result = runTrustApplyWorkflow(request);
  } catch (error) {
    return inputFailure(deps, failure(EXIT_CODES.operationalFailure, errorDetail(error)));
  }
  return { trustResult: buildTrustReport('apply', result, calls), trustCalls: calls };
}

export function createTrustRevokeRouteContext(args: readonly string[], deps: TrustEdgeDeps = {}): RouteContext {
  const parsedResult = parseArgs(args, 'revoke', deps);
  if (!parsedResult.ok) return parsedResult.context;
  const parsed = parsedResult.parsed;
  const override = deps.request ?? {};
  const packageName = override.packageName ?? parsed.packageName;
  const secretFailure = scanForSecrets([
    ['packageName', parsed.packageName],
    ['request.packageName', override.packageName],
    ['account', override.account]
  ]);
  if (secretFailure !== undefined) return inputFailure(deps, secretFailure);

  const calls = deps.calls ?? [];
  const defaults: TrustRevokeWorkflowRequest = {
    packageName: packageName as string,
    account: override.account ?? RECORDING_ACCOUNT,
    confirmations: {},
    boundaries: {
      trust: createRecordingTrustBoundary(calls),
      clock: clockFrom(deps)
    }
  };
  const request: TrustRevokeWorkflowRequest = {
    ...defaults,
    ...override,
    packageName: packageName as string,
    confirmations: override.confirmations as TrustRevokeWorkflowRequest['confirmations'],
    boundaries: { ...defaults.boundaries, ...(override.boundaries ?? {}) }
  };
  let result: TrustWorkflowResult;
  try {
    result = runTrustRevokeWorkflow(request);
  } catch (error) {
    return inputFailure(deps, failure(EXIT_CODES.operationalFailure, errorDetail(error)));
  }
  return { trustResult: buildTrustReport('revoke', result, calls), trustCalls: calls };
}
