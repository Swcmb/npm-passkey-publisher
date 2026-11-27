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
    return {
      ok: false,
      error: redact(`status read failed: ${message}`),
      exitCode: EXIT_CODES.usageError
    };
  }
}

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
    return {
      ...base,
      check: 'NOT_REQUIRED',
      evidenceSource: 'local',
      at: operation.updatedAt,
      message: `no remote postcondition to verify for ${operation.operationId} (${operation.riskClass}, ${operation.state})`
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
  // Remaining reachable state: SUCCEEDED.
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
    return {
      ...base,
      check: 'VERIFIED',
      evidenceSource: gate.evidenceSource,
      at: clock.now().toISOString(),
      observedDigest: verdict.observedDigest ?? operation.expectedDigest,
      message:
        verdict.observedDigest === undefined
          ? 'registry read-back confirms the tarball digest matches the approved digest'
          : 'registry read-back: tarball digest matches the approved digest'
    };
  }
  return {
    ...base,
    check: 'POSTCONDITION_MISMATCH',
    evidenceSource: gate.evidenceSource,
    at: clock.now().toISOString(),
    observedDigest: verdict.observedDigest,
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
    lines.push(
      `check ${check.operationId} check=${check.check} evidence=${check.evidenceSource}@${check.at}${digest}`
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
    return {
      ok: false,
      error: redact(`verify read failed: ${message}`),
      exitCode: EXIT_CODES.usageError
    };
  }
}
