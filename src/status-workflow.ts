// SPDX-License-Identifier: GPL-3.0-or-later
import { EXIT_CODES } from './exit-codes.js';
import { redact } from './redact.js';

/**
 * T-16 read-only status/verify workflow. Aggregates persisted scheduler state
 * (T-11) plus already-recorded stage/trust/oidc workflow outcomes (T-13/14/15)
 * into a structured, sanitized report. NO new remote operations, NO second
 * state machine: every state shown is read from the injected read model and
 * every derived flag is computed from persisted state only.
 */

export type EvidenceSource = 'local' | 'mock' | 'contract' | 'real';

export interface StatusClock {
  now(): Date;
}

export function systemStatusClock(): StatusClock {
  return { now: () => new Date() };
}

export interface StatusTransitionSummary {
  from: string;
  to: string;
  note?: string;
  at: string;
}

export interface StatusOperationSummary {
  runId: string;
  operationId: string;
  catalogId: string;
  packageName?: string;
  riskClass: string;
  state: string;
  stateNote?: string;
  expectedDigest?: string;
  reconcileVerdict?: string;
  attempts: number;
  updatedAt: string;
}

export interface StatusRunSummary {
  runId: string;
  batchId: string;
  manifestHash: string;
  registryUrl: string;
  account: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface StatusReadModel {
  getRun(runId: string): StatusRunSummary | undefined;
  getOperations(runId: string): readonly StatusOperationSummary[];
  getTransitions(runId: string, operationId: string): readonly StatusTransitionSummary[];
}

export interface VerifyGateRequest {
  runId: string;
  operationId: string;
  packageName: string;
  catalogId: string;
  expectedDigest?: string;
}

export type VerifyGateVerdict =
  | { applied: true; digestMatch: true; observedDigest?: string }
  | { applied: true; digestMatch: false; observedDigest: string }
  | { applied: false };

export interface VerifyGate {
  readonly evidenceSource: EvidenceSource;
  reconcile(request: VerifyGateRequest): VerifyGateVerdict;
}

export interface WorkflowOutcomeRecord {
  runId: string;
  workflow: string;
  operationId?: string;
  state: string;
  message?: string;
  evidenceSource: EvidenceSource;
  at: string;
}

export interface StatusEvidence {
  source: EvidenceSource;
  at: string;
}

export type PostconditionProvenance =
  | 'observed-verified'
  | 'unverified'
  | 'unresolved'
  | 'mismatch'
  | 'not-required'
  | 'pending'
  | 'failed';

export interface StatusTransitionView {
  seq: number;
  from: string;
  to: string;
  at: string;
  note?: string;
}

export interface StatusOperationView {
  operationId: string;
  catalogId: string;
  packageName?: string;
  riskClass: string;
  state: string;
  postcondition: PostconditionProvenance;
  evidence: StatusEvidence;
  attempts: number;
  stateNote?: string;
  transitions: StatusTransitionView[];
}

export interface StatusWorkflowOutcomeView {
  workflow: string;
  operationId?: string;
  state: string;
  message?: string;
  evidenceSource: EvidenceSource;
  at: string;
}

export interface StatusWorkflowReport {
  runId: string;
  batchId: string;
  manifestHash: string;
  registryUrl: string;
  account: string;
  runStatus: string;
  evidenceSource: 'local';
  generatedAt: string;
  operations: StatusOperationView[];
  workflowOutcomes: StatusWorkflowOutcomeView[];
}

export interface StatusWorkflowOptions {
  readModel: StatusReadModel;
  clock?: StatusClock;
  workflowOutcomes?: readonly WorkflowOutcomeRecord[];
  debug?: boolean;
}

export type StatusWorkflowResult =
  | { ok: true; report: StatusWorkflowReport; output: string; exitCode: number }
  | { ok: false; error: string; exitCode: number };

export type VerifyCheckLabel =
  | 'VERIFIED'
  | 'PENDING'
  | 'UNKNOWN_OUTCOME'
  | 'POSTCONDITION_MISMATCH'
  | 'NOT_REQUIRED';

export interface VerifyCheck {
  operationId: string;
  catalogId: string;
  packageName?: string;
  state: string;
  check: VerifyCheckLabel;
  evidenceSource: EvidenceSource;
  at: string;
  observedDigest?: string;
  /**
   * Where observedDigest came from: 'gate-observed' when the gate returned the
   * digest it actually read back, 'approved-fallback' when the gate only
   * declared a match without returning an observed digest (the reported value
   * is then the approved digest, kept in approvedDigest, not a read-back).
   */
  observedDigestProvenance?: 'gate-observed' | 'approved-fallback';
  approvedDigest?: string;
  message: string;
}

export type VerifyOverall =
  | 'VERIFIED'
  | 'PENDING'
  | 'UNKNOWN_OUTCOME'
  | 'POSTCONDITION_MISMATCH'
  | 'FAILED';

export interface VerifyRunReport {
  runId: string;
  batchId: string;
  manifestHash: string;
  registryUrl: string;
  account: string;
  runStatus: string;
  overall: VerifyOverall;
  gateEvidenceSource: EvidenceSource | 'none';
  realGateObserved: boolean;
  realGateStatus: 'pending' | 'observed';
  quarantined: boolean;
  generatedAt: string;
  checks: VerifyCheck[];
}

export interface VerifyRunOptions {
  readModel: StatusReadModel;
  clock?: StatusClock;
  gate?: VerifyGate;
}

export type VerifyRunResult =
  | { ok: true; report: VerifyRunReport; output: string; exitCode: number }
  | { ok: false; error: string; exitCode: number };

function deepRedact<T>(value: T): T {
  if (typeof value === 'string') return redact(value) as unknown as T;
  if (Array.isArray(value)) return value.map((entry) => deepRedact(entry)) as unknown as T;
  if (value !== null && typeof value === 'object') {
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      copy[key] = deepRedact(entry);
    }
    return copy as unknown as T;
  }
  return value;
}

/**
 * Derived provenance flag computed from persisted state only — never a new
 * lifecycle state (FR-14/AC-18). SUCCEEDED is only "observed-verified" when the
 * scheduler recorded an applied-and-verified reconciliation; a bare SUCCEEDED
 * with an approved digest stays "unverified" until a real gate observes it.
 */
function derivePostcondition(operation: StatusOperationSummary): PostconditionProvenance {
  switch (operation.state) {
    case 'POSTCONDITION_MISMATCH':
      return 'mismatch';
    case 'UNKNOWN_OUTCOME':
      return 'unresolved';
    case 'FAILED':
      return 'failed';
    case 'SUCCEEDED':
      if (operation.expectedDigest === undefined) return 'not-required';
      return operation.reconcileVerdict === 'applied-verified' ? 'observed-verified' : 'unverified';
    case 'SKIPPED':
    case 'BLOCKED_BY_POLICY':
      return 'not-required';
    default:
      return 'pending';
  }
}

function renderStatusOutput(
  report: StatusWorkflowReport,
  debug: boolean
): string {
  const lines: string[] = [
    `run=${report.runId} batch=${report.batchId} runStatus=${report.runStatus} evidenceSource=${report.evidenceSource} generatedAt=${report.generatedAt}`,
    `manifestHash=${report.manifestHash} registry=${report.registryUrl} account=${report.account}`
  ];
  for (const operation of report.operations) {
    const note = operation.stateNote === undefined ? '' : ` note=${operation.stateNote}`;
    lines.push(
      `operation ${operation.operationId} state=${operation.state}${note} ` +
      `evidence=${operation.evidence.source}@${operation.evidence.at} ` +
      `postcondition=${operation.postcondition} attempts=${operation.attempts}`
    );
  }
  for (const outcome of report.workflowOutcomes) {
    const target = outcome.operationId === undefined ? '' : ` operation=${outcome.operationId}`;
    lines.push(
      `workflow ${outcome.workflow}${target} state=${outcome.state} ` +
      `evidence=${outcome.evidenceSource}@${outcome.at}`
    );
  }
  if (debug) {
    for (const operation of report.operations) {
      for (const transition of operation.transitions) {
        const note = transition.note === undefined ? '' : ` note=${transition.note}`;
        lines.push(
          `operation ${operation.operationId} transition ${transition.seq} ` +
          `${transition.from}->${transition.to}${note}`
        );
      }
    }
  }
  return lines.join('\n');
}

export function runStatus(runId: string, options: StatusWorkflowOptions): StatusWorkflowResult {
  const model = options.readModel;
  try {
    const run = model.getRun(runId);
    if (run === undefined) {
      return {
        ok: false,
        error: redact(`unknown run ${runId}`),
        exitCode: EXIT_CODES.usageError
      };
    }
    const operations = model.getOperations(runId);
    const views: StatusOperationView[] = operations.map((operation) => {
      const transitions = model.getTransitions(runId, operation.operationId).map((transition, seq) => ({
        seq,
        from: transition.from,
        to: transition.to,
        at: transition.at,
        ...(transition.note === undefined ? {} : { note: transition.note })
      }));
      return {
        operationId: operation.operationId,
        catalogId: operation.catalogId,
        ...(operation.packageName === undefined ? {} : { packageName: operation.packageName }),
        riskClass: operation.riskClass,
        state: operation.state,
        postcondition: derivePostcondition(operation),
        evidence: { source: 'local' as const, at: operation.updatedAt },
        attempts: operation.attempts,
        ...(operation.stateNote === undefined ? {} : { stateNote: operation.stateNote }),
        transitions
      };
    });
    const workflowOutcomes: StatusWorkflowOutcomeView[] = (options.workflowOutcomes ?? [])
      .filter((outcome) => outcome.runId === runId)
      .map((outcome) => ({
        workflow: outcome.workflow,
        ...(outcome.operationId === undefined ? {} : { operationId: outcome.operationId }),
        state: outcome.state,
        ...(outcome.message === undefined ? {} : { message: outcome.message }),
        evidenceSource: outcome.evidenceSource,
        at: outcome.at
      }));
    const generatedAt = (options.clock ?? systemStatusClock()).now().toISOString();
    const report: StatusWorkflowReport = deepRedact({
      runId: run.runId,
      batchId: run.batchId,
      manifestHash: run.manifestHash,
      registryUrl: run.registryUrl,
      account: run.account,
      runStatus: run.status,
      evidenceSource: 'local' as const,
      generatedAt,
      operations: views,
      workflowOutcomes
    });
    const output = redact(renderStatusOutput(report, options.debug === true));
    return { ok: true, report, output, exitCode: EXIT_CODES.success };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Intent: an unreadable/misconfigured status source is a usage/configura-
    // tion error (exit 2), not an operational failure — the CLI cannot know
    // which run ids exist at all when its state source cannot be read.
    return {
      ok: false,
      error: redact(`status read failed: ${message}`),
      exitCode: EXIT_CODES.usageError
    };
  }
}

/**
 * C-9 no-argument status overview. The pure core reads only already-injected
 * non-secret snapshots; it has no file, process, registry or credential
 * boundary of its own. An absent snapshot is reported as UNAVAILABLE, never
 * as an empty success: the overall verdict stays DEGRADED (exit 4), and a
 * config policy block (exit 3) is preserved.
 */

export interface StatusOverviewAccount {
  account: string;
  registryUrl: string;
  lastRunId?: string;
  firstSeenAt?: string;
}

export interface StatusOverviewTrustEntry {
  packageName: string;
  repository?: string;
  workflow?: string;
  lastAppliedAt?: string;
  lastRunId?: string;
}

/** Optional read-only extensions supplied by the durable scheduler store. */
export interface StatusOverviewReadModel extends StatusReadModel {
  listRunIds?(): readonly string[];
  listAccountReferences?(): readonly StatusOverviewAccount[];
  listTrustConfigs?(): readonly StatusOverviewTrustEntry[];
}

export interface StatusOverviewConfig {
  state: 'AVAILABLE' | 'UNAVAILABLE' | 'INVALID' | 'REJECTED';
  evidenceSource: EvidenceSource | 'none';
  at: string;
  registryUrl?: string;
  publishMode?: string;
  trustPermission?: string;
  writeConcurrency?: number;
  detail?: string;
  exitCode?: number;
}

export interface StatusOverviewCredential {
  name: string;
  state: string;
  evidence: string;
  at: string;
  detail?: string;
}

export interface StatusOverviewEdgeInputs {
  config: StatusOverviewConfig;
  credentials: readonly StatusOverviewCredential[];
}

export interface StatusOverviewRun {
  runId: string;
  batchId: string;
  account: string;
  status: string;
  updatedAt: string;
}

export interface StatusOverviewReport {
  kind: 'status-overview';
  overall: 'AVAILABLE' | 'DEGRADED';
  evidenceSource: 'local';
  generatedAt: string;
  accounts: StatusOverviewAccount[];
  config: StatusOverviewConfig;
  credentials: StatusOverviewCredential[];
  runs: StatusOverviewRun[];
  trust: {
    state: 'AVAILABLE' | 'UNAVAILABLE';
    entries: StatusOverviewTrustEntry[];
    evidenceSource: EvidenceSource | 'none';
    at: string;
  };
  degraded: string[];
}

export interface StatusOverviewOptions {
  readModel: StatusOverviewReadModel;
  config?: StatusOverviewConfig;
  credentials?: readonly StatusOverviewCredential[];
  clock?: StatusClock;
}

export type StatusOverviewResult =
  | { ok: true; report: StatusOverviewReport; output: string; exitCode: number }
  | { ok: false; error: string; exitCode: number };

function renderStatusOverviewOutput(report: StatusOverviewReport): string {
  const sectionState = (name: string): string => report.degraded.includes(name) ? 'UNAVAILABLE' : 'AVAILABLE';
  const lines: string[] = [
    `STATUS OVERVIEW: overall=${report.overall} config=${sectionState('config')} ` +
    `credentials=${sectionState('credentials')} accounts=${sectionState('accounts')} ` +
    `runs=${sectionState('runs')} trust=${report.trust.state} ` +
    `evidenceSource=${report.evidenceSource} generatedAt=${report.generatedAt}`
  ];
  const config = report.config;
  if (config.state === 'AVAILABLE') {
    lines.push(
      `config state=AVAILABLE registry=${config.registryUrl ?? ''} publishMode=${config.publishMode ?? ''} ` +
      `trustPermission=${config.trustPermission ?? ''} writeConcurrency=${config.writeConcurrency ?? ''} ` +
      `evidence=${config.evidenceSource}@${config.at}`
    );
  } else {
    lines.push(
      `config state=${config.state} evidence=${config.evidenceSource}@${config.at}` +
      (config.detail === undefined ? '' : ` detail=${config.detail}`)
    );
  }
  for (const account of report.accounts) {
    lines.push(
      `account account=${account.account} registry=${account.registryUrl} ` +
      `lastRunId=${account.lastRunId ?? ''} evidence=local@${account.firstSeenAt ?? report.generatedAt}`
    );
  }
  if (report.accounts.length === 0) {
    lines.push(`account state=NONE evidence=local@${report.generatedAt}`);
  }
  for (const credential of report.credentials) {
    lines.push(
      `credential ${credential.name} state=${credential.state} evidence=${credential.evidence}@${credential.at}` +
      (credential.detail === undefined ? '' : ` detail=${credential.detail}`)
    );
  }
  for (const run of report.runs) {
    lines.push(
      `batch run ${run.runId} status=${run.status} account=${run.account} batchId=${run.batchId} ` +
      `evidence=local@${run.updatedAt}`
    );
  }
  lines.push(
    `trust state=${report.trust.state} entries=${report.trust.entries.length} ` +
    `evidence=${report.trust.evidenceSource}@${report.trust.at}`
  );
  for (const entry of report.trust.entries) {
    lines.push(
      `trust entry package=${entry.packageName} repository=${entry.repository ?? ''} ` +
      `workflow=${entry.workflow ?? ''} lastAppliedAt=${entry.lastAppliedAt ?? ''} ` +
      `lastRunId=${entry.lastRunId ?? ''} evidence=local@${entry.lastAppliedAt ?? report.generatedAt}`
    );
  }
  if (report.degraded.length > 0) lines.push(`degraded=${report.degraded.join(',')}`);
  lines.push('note: no remote reads or writes; all evidence is local or candidate');
  return lines.join('\n');
}

export function runStatusOverview(options: StatusOverviewOptions): StatusOverviewResult {
  try {
    const clock = options.clock ?? systemStatusClock();
    const generatedAt = clock.now().toISOString();
    const model = options.readModel;
    const degraded: string[] = [];

    const config = options.config;
    if (config === undefined || config.state !== 'AVAILABLE') degraded.push('config');
    if ((options.credentials?.length ?? 0) === 0) degraded.push('credentials');

    let accounts: StatusOverviewAccount[];
    try {
      accounts = [...(model.listAccountReferences?.() ?? [])];
      if (model.listAccountReferences === undefined) degraded.push('accounts');
    } catch {
      accounts = [];
      degraded.push('accounts');
    }

    let runs: StatusOverviewRun[];
    try {
      runs = (model.listRunIds?.() ?? []).flatMap((runId) => {
        const run = model.getRun(runId);
        return run === undefined ? [] : [{
          runId: run.runId,
          batchId: run.batchId,
          account: run.account,
          status: run.status,
          updatedAt: run.updatedAt
        }];
      });
      if (model.listRunIds === undefined) degraded.push('runs');
    } catch {
      runs = [];
      degraded.push('runs');
    }

    let trust: StatusOverviewReport['trust'];
    try {
      const entries = model.listTrustConfigs?.();
      if (entries === undefined) {
        degraded.push('trust');
        trust = { state: 'UNAVAILABLE', entries: [], evidenceSource: 'none', at: generatedAt };
      } else {
        trust = {
          state: 'AVAILABLE',
          entries: [...entries],
          evidenceSource: 'local',
          at: generatedAt
        };
      }
    } catch {
      degraded.push('trust');
      trust = { state: 'UNAVAILABLE', entries: [], evidenceSource: 'none', at: generatedAt };
    }

    const overall = degraded.length === 0 ? 'AVAILABLE' : 'DEGRADED';
    const report = deepRedact<StatusOverviewReport>({
      kind: 'status-overview',
      overall,
      evidenceSource: 'local',
      generatedAt,
      accounts,
      config: config ?? {
        state: 'UNAVAILABLE',
        evidenceSource: 'none',
        at: generatedAt,
        detail: 'no local config snapshot was supplied'
      },
      credentials: [...(options.credentials ?? [])],
      runs,
      trust,
      degraded
    });
    const output = redact(renderStatusOverviewOutput(report));
    const exitCode = config?.exitCode === EXIT_CODES.policyBlock
      ? EXIT_CODES.policyBlock
      : overall === 'AVAILABLE'
        ? EXIT_CODES.success
        : EXIT_CODES.userActionRequired;
    return { ok: true, report, output, exitCode };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      error: redact(`status overview read failed: ${message}`),
      exitCode: EXIT_CODES.usageError
    };
  }
}

/**
 * States whose writes never completed a verified publish — including FAILED
 * and NEEDS_USER_ACTION — so no digest check applies and the check label is
 * NOT_REQUIRED; the run-level FAILED verdict is still derived from the
 * operation state below (overall FAILED, exit 1).
 */
const NOT_REQUIRED_STATES: readonly string[] = [
  'SKIPPED',
  'BLOCKED_BY_POLICY',
  'FAILED',
  'NEEDS_USER_ACTION'
];
const PRE_WRITE_STATES: readonly string[] = ['DISCOVERED', 'PREFLIGHT_OK', 'AUTH_PENDING', 'AUTHENTICATED'];

const MISMATCH_MESSAGE =
  'confirmed remote digest mismatch: wrong bytes published; run quarantined; ' +
  'user-directed remediation required; no automatic retry/rollback/republish';
const GATE_UNKNOWN_MESSAGE =
  'remote read-back unavailable; outcome remains UNKNOWN_OUTCOME; reconcile before any retry';

function buildVerifyCheck(
  runId: string,
  operation: StatusOperationSummary,
  gate: VerifyGate | undefined,
  clock: StatusClock
): VerifyCheck {
  const base = {
    operationId: operation.operationId,
    catalogId: operation.catalogId,
    ...(operation.packageName === undefined ? {} : { packageName: operation.packageName }),
    state: operation.state
  };
  if (operation.riskClass === 'read-only' || NOT_REQUIRED_STATES.includes(operation.state)) {
    const message = operation.state === 'FAILED'
      ? `operation ${operation.operationId} FAILED: the write did not complete a verified publish, so no digest check applies (check NOT_REQUIRED)`
      : operation.state === 'NEEDS_USER_ACTION'
        ? `operation ${operation.operationId} NEEDS_USER_ACTION: the write did not complete a verified publish, so no digest check applies (check NOT_REQUIRED)`
        : `no remote postcondition to verify for ${operation.operationId} (${operation.riskClass}, ${operation.state})`;
    return {
      ...base,
      check: 'NOT_REQUIRED',
      evidenceSource: 'local',
      at: operation.updatedAt,
      message
    };
  }
  if (operation.state === 'POSTCONDITION_MISMATCH') {
    return {
      ...base,
      check: 'POSTCONDITION_MISMATCH',
      evidenceSource: 'local',
      at: operation.updatedAt,
      message: MISMATCH_MESSAGE
    };
  }
  if (operation.state === 'UNKNOWN_OUTCOME' || operation.state === 'EXECUTING' || operation.state === 'VERIFYING') {
    return {
      ...base,
      check: 'UNKNOWN_OUTCOME',
      evidenceSource: 'local',
      at: operation.updatedAt,
      message: 'operation outcome after a possible write is unresolved; reconcile before any retry'
    };
  }
  if (PRE_WRITE_STATES.includes(operation.state)) {
    return {
      ...base,
      check: 'PENDING',
      evidenceSource: 'local',
      at: operation.updatedAt,
      message: 'operation has not written yet; nothing to verify; real gate remains PENDING'
    };
  }
  // After the guards above, the only remaining reachable OP_STATES value is
  // SUCCEEDED (read-only/SKIPPED/BLOCKED_BY_POLICY/FAILED/NEEDS_USER_ACTION,
  // POSTCONDITION_MISMATCH, UNKNOWN_OUTCOME/EXECUTING/VERIFYING and the four
  // pre-write states are all handled) — verify the remote postcondition now.
  if (operation.expectedDigest === undefined) {
    return {
      ...base,
      check: 'PENDING',
      evidenceSource: 'local',
      at: operation.updatedAt,
      message: 'no approved digest recorded; nothing to verify; real gate remains PENDING'
    };
  }
  if (gate === undefined) {
    return {
      ...base,
      check: 'PENDING',
      evidenceSource: 'local',
      at: operation.updatedAt,
      message: 'verification gate not connected; remote postcondition unverified; real gate remains PENDING'
    };
  }
  const request: VerifyGateRequest = {
    runId,
    operationId: operation.operationId,
    packageName: operation.packageName ?? '',
    catalogId: operation.catalogId,
    expectedDigest: operation.expectedDigest
  };
  let verdict: VerifyGateVerdict;
  try {
    verdict = gate.reconcile(request);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ...base,
      check: 'UNKNOWN_OUTCOME',
      evidenceSource: gate.evidenceSource,
      at: clock.now().toISOString(),
      message: redact(`${GATE_UNKNOWN_MESSAGE} (gate error: ${message})`)
    };
  }
  if (!verdict.applied) {
    return {
      ...base,
      check: 'UNKNOWN_OUTCOME',
      evidenceSource: gate.evidenceSource,
      at: clock.now().toISOString(),
      message: 'registry reports the operation as not applied; reconcile before any retry'
    };
  }
  if (verdict.digestMatch) {
    const gateObserved = verdict.observedDigest !== undefined;
    return {
      ...base,
      check: 'VERIFIED',
      evidenceSource: gate.evidenceSource,
      at: clock.now().toISOString(),
      observedDigest: verdict.observedDigest ?? operation.expectedDigest,
      observedDigestProvenance: gateObserved ? 'gate-observed' : 'approved-fallback',
      approvedDigest: operation.expectedDigest,
      message: gateObserved
        ? 'registry read-back: tarball digest matches the approved digest'
        : 'gate declared the tarball digest matches the approved digest without returning an observed digest'
    };
  }
  return {
    ...base,
    check: 'POSTCONDITION_MISMATCH',
    evidenceSource: gate.evidenceSource,
    at: clock.now().toISOString(),
    observedDigest: verdict.observedDigest,
    observedDigestProvenance: 'gate-observed',
    approvedDigest: operation.expectedDigest,
    message: MISMATCH_MESSAGE
  };
}

function renderVerifyOutput(report: VerifyRunReport): string {
  const lines: string[] = [
    `run=${report.runId} runStatus=${report.runStatus} overall=${report.overall} ` +
    `gateEvidenceSource=${report.gateEvidenceSource} realGate=${report.realGateStatus} ` +
    `quarantined=${report.quarantined} generatedAt=${report.generatedAt}`,
    `manifestHash=${report.manifestHash} registry=${report.registryUrl} account=${report.account}`
  ];
  for (const check of report.checks) {
    const digest = check.observedDigest === undefined ? '' : ` observedDigest=${check.observedDigest}`;
    const provenance = check.observedDigestProvenance === undefined ? '' : ` observedDigestSource=${check.observedDigestProvenance}`;
    const approved = check.approvedDigest === undefined ? '' : ` approvedDigest=${check.approvedDigest}`;
    lines.push(
      `check ${check.operationId} check=${check.check} evidence=${check.evidenceSource}@${check.at}${digest}${provenance}${approved}`
    );
    lines.push(`message: ${check.message}`);
  }
  return lines.join('\n');
}

export function verifyRun(runId: string, options: VerifyRunOptions): VerifyRunResult {
  const model = options.readModel;
  try {
    const run = model.getRun(runId);
    if (run === undefined) {
      return {
        ok: false,
        error: redact(`unknown run ${runId}`),
        exitCode: EXIT_CODES.usageError
      };
    }
    const operations = model.getOperations(runId);
    const clock = options.clock ?? systemStatusClock();
    const gate = options.gate;
    const checks = operations.map((operation) => buildVerifyCheck(runId, operation, gate, clock));
    const hasMismatch =
      checks.some((check) => check.check === 'POSTCONDITION_MISMATCH') ||
      operations.some((operation) => operation.state === 'POSTCONDITION_MISMATCH');
    const hasFailed = operations.some((operation) => operation.state === 'FAILED');
    const hasUnknown = checks.some((check) => check.check === 'UNKNOWN_OUTCOME');
    const hasPending = checks.some((check) => check.check === 'PENDING');
    const hasVerified = checks.some((check) => check.check === 'VERIFIED');
    let overall: VerifyOverall;
    let exitCode: number;
    if (hasMismatch) {
      // AC-21 mapping note: POSTCONDITION_MISMATCH shares exit code 3 (policy/
      // security block) with pre-write BLOCKED_BY_POLICY refusals by design —
      // the 4-code exit budget has no dedicated mismatch code, so the distinct
      // state label + quarantine flag carry the differing semantics.
      overall = 'POSTCONDITION_MISMATCH';
      exitCode = EXIT_CODES.policyBlock;
    } else if (hasFailed) {
      overall = 'FAILED';
      exitCode = EXIT_CODES.operationalFailure;
    } else if (hasUnknown) {
      overall = 'UNKNOWN_OUTCOME';
      exitCode = EXIT_CODES.userActionRequired;
    } else if (hasPending || !hasVerified) {
      overall = 'PENDING';
      exitCode = EXIT_CODES.userActionRequired;
    } else {
      overall = 'VERIFIED';
      exitCode = EXIT_CODES.success;
    }
    const realGateObserved = gate?.evidenceSource === 'real' && overall === 'VERIFIED';
    const report: VerifyRunReport = deepRedact({
      runId: run.runId,
      batchId: run.batchId,
      manifestHash: run.manifestHash,
      registryUrl: run.registryUrl,
      account: run.account,
      runStatus: run.status,
      overall,
      gateEvidenceSource: gate?.evidenceSource ?? 'none',
      realGateObserved,
      realGateStatus: realGateObserved ? 'observed' as const : 'pending' as const,
      quarantined: overall === 'POSTCONDITION_MISMATCH',
      generatedAt: clock.now().toISOString(),
      checks
    });
    const output = redact(renderVerifyOutput(report));
    return { ok: true, report, output, exitCode };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Same intent as runStatus: unreadable state source = usage/config error
    // (exit 2); gate read-back failures are handled per-check as
    // UNKNOWN_OUTCOME above and never reach this catch.
    return {
      ok: false,
      error: redact(`verify read failed: ${message}`),
      exitCode: EXIT_CODES.usageError
    };
  }
}
