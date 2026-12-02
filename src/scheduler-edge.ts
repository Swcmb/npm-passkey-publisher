// SPDX-License-Identifier: GPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  STATUS_STATE_FILE_ENV,
  type BatchRunReport,
  type RouteContext,
  type SchedulerCancelReport,
  type SchedulerReconciliationView,
  type SchedulerResumeReport
} from './commands.js';
import { EXIT_CODES } from './exit-codes.js';
import {
  authorizeWrite,
  planManifest,
  type Manifest,
  type ManifestPlan
} from './manifest.js';
import { containsSecret, redact } from './redact.js';
import {
  BatchScheduler,
  type OperationExecutor,
  type RegistryReconcileQuery,
  type RegistryReconcileVerdict,
  type SchedulerClock
} from './scheduler.js';
import { SchedulerStore } from './scheduler-store.js';
import { isTerminalOpState, type OpState } from './scheduler-state.js';

/**
 * C-8 synchronous CLI edge for scheduler-backed batch run, resume, and cancel.
 *
 * `BatchScheduler` is asynchronous and its real executor/reconciler belongs to
 * programmatic callers only. This facade is built directly on the synchronous
 * `SchedulerStore` so `runCli` can stay synchronous. It creates and mutates
 * durable local state only: no process, network, browser, credential, or real
 * registry boundary is reachable from here. Recording stand-ins throw if an
 * accidental write attempt is made.
 */

export interface SchedulerEdgeDeps {
  env?: NodeJS.ProcessEnv;
  /** Injected store bypasses the environment backend (useful for in-memory tests). */
  store?: SchedulerStore;
  /** Programmatic approval: `{ manifest | manifestPath, capability, candidateArtifactDigest }`. */
  approval?: unknown;
  runId?: string;
  now?: () => Date;
  readFile?: (path: string) => string;
  /** Synchronous registry read-back supplied by the caller; absence means unavailable. */
  reconcile?: (query: RegistryReconcileQuery) => RegistryReconcileVerdict;
  spawn?: (...args: unknown[]) => never;
  registry?: {
    publish?: (...args: unknown[]) => never;
    write?: (...args: unknown[]) => never;
    reconcile?: (query: RegistryReconcileQuery) => RegistryReconcileVerdict;
  };
  calls?: string[];
}

interface EdgeFailure {
  exitCode: number;
  detail: string;
}

interface StoreHandle {
  store: SchedulerStore;
  dispose?: () => void;
}

const BEFORE_WRITE_STATES: readonly OpState[] = [
  'DISCOVERED',
  'PREFLIGHT_OK',
  'AUTH_PENDING',
  'AUTHENTICATED'
];

const FINAL_RECONCILE_VERDICTS = ['not-applied', 'applied-verified', 'applied-digest-mismatch', 'unavailable'];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function failure(exitCode: number, detail: string): EdgeFailure {
  return { exitCode, detail: redact(detail) };
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function recordingBoundaries(deps: SchedulerEdgeDeps, calls: string[]): {
  spawn: (...args: unknown[]) => never;
  registry: {
    publish: (...args: unknown[]) => never;
    write: (...args: unknown[]) => never;
  };
} {
  const record = (name: string): never => {
    calls.push(name);
    throw new Error(`${name} reached a write boundary`);
  };
  return {
    spawn: deps.spawn ?? ((): never => record('spawn')),
    registry: {
      publish: deps.registry?.publish ?? ((): never => record('registry.publish')),
      write: deps.registry?.write ?? ((): never => record('registry.write'))
    }
  };
}

function checkStateFile(deps: SchedulerEdgeDeps): EdgeFailure | undefined {
  if (deps.store !== undefined) return undefined;
  const statePath = (deps.env ?? process.env)[STATUS_STATE_FILE_ENV];
  if (statePath === undefined || statePath === '') {
    return failure(
      EXIT_CODES.usageError,
      `SCHEDULER USAGE ERROR: no state file configured; set ${STATUS_STATE_FILE_ENV} to the scheduler state database path`
    );
  }
  if (!existsSync(statePath)) {
    return failure(EXIT_CODES.usageError, 'SCHEDULER USAGE ERROR: state file does not exist');
  }
  return undefined;
}

function openWritableStore(deps: SchedulerEdgeDeps): StoreHandle | EdgeFailure {
  if (deps.store !== undefined) return { store: deps.store };
  const missing = checkStateFile(deps);
  if (missing !== undefined) return missing;
  const statePath = (deps.env ?? process.env)[STATUS_STATE_FILE_ENV] as string;
  try {
    const connection = new DatabaseSync(statePath);
    return { store: new SchedulerStore({ connection }), dispose: () => connection.close() };
  } catch {
    return failure(EXIT_CODES.usageError, 'SCHEDULER USAGE ERROR: unable to open the scheduler state database');
  }
}

function assertShape(args: readonly string[], expected: readonly string[]): EdgeFailure | undefined {
  if (args.length !== expected.length || expected.some((value, index) => args[index] !== value)) {
    return failure(EXIT_CODES.usageError, 'SCHEDULER USAGE ERROR: unexpected command argument shape');
  }
  return undefined;
}

function assertIdShape(args: readonly string[], command: 'resume' | 'cancel'): EdgeFailure | undefined {
  if (args.length !== 2 || args[0] !== command || (args[1] ?? '').trim().length === 0) {
    return failure(EXIT_CODES.usageError, 'SCHEDULER USAGE ERROR: unexpected command argument shape');
  }
  return undefined;
}

function secretArgFailure(args: readonly string[]): EdgeFailure | undefined {
  if (args.some((arg) => containsSecret(arg))) {
    return failure(EXIT_CODES.policyBlock, 'SCHEDULER SECRET BOUNDARY: argv contains a secret sentinel [REDACTED]');
  }
  return undefined;
}

function resolveManifest(
  approval: Record<string, unknown>,
  deps: SchedulerEdgeDeps
): { manifest: Manifest; source: string } | EdgeFailure {
  const planned = approval['plan'];
  const inlineManifest = isObject(planned) ? planned['manifest'] : undefined;
  if (isObject(inlineManifest)) {
    return { manifest: inlineManifest as unknown as Manifest, source: 'injected-plan' };
  }
  const path = approval['manifestPath'];
  if (typeof path !== 'string' || path.trim().length === 0) {
    return failure(
      EXIT_CODES.userActionRequired,
      'BATCH RUN NEEDS USER ACTION: supply a manifest plan or manifest path with the approval'
    );
  }
  if (containsSecret(path)) {
    return failure(EXIT_CODES.policyBlock, 'APPROVAL BLOCKED: field=manifestPath contains a secret sentinel [REDACTED]');
  }
  let text: string;
  try {
    text = (deps.readFile ?? ((value: string) => readFileSync(value, 'utf8')))(path);
  } catch {
    return failure(EXIT_CODES.usageError, 'BATCH RUN USAGE ERROR: unable to read the local manifest path');
  }
  try {
    return { manifest: JSON.parse(text) as Manifest, source: 'approved-manifest-path' };
  } catch {
    return failure(EXIT_CODES.usageError, 'BATCH RUN USAGE ERROR: manifest is not valid JSON');
  }
}

interface ApprovedPlan {
  plan: ManifestPlan;
  source: string;
  candidateArtifactDigest: string;
}

function validateApproval(
  raw: unknown,
  deps: SchedulerEdgeDeps,
  boundaries: ReturnType<typeof recordingBoundaries>
): ApprovedPlan | EdgeFailure {
  if (!isObject(raw)) {
    return failure(
      EXIT_CODES.userActionRequired,
      'BATCH RUN NEEDS USER ACTION: supply NPM_PASSKEY_BATCH_APPROVAL or an injected approval'
    );
  }
  const resolved = resolveManifest(raw, deps);
  if ('exitCode' in resolved) return resolved;

  const candidateArtifactDigest = raw['candidateArtifactDigest'];
  if (typeof candidateArtifactDigest !== 'string' || candidateArtifactDigest.length === 0) {
    return failure(EXIT_CODES.userActionRequired, 'BATCH RUN NEEDS USER ACTION: candidateArtifactDigest is required');
  }
  const capability = raw['capability'];
  if (capability === undefined || capability === null) {
    return failure(EXIT_CODES.userActionRequired, 'BATCH RUN NEEDS USER ACTION: a signed approval capability is required');
  }
  if (containsSecret(candidateArtifactDigest)) {
    return failure(EXIT_CODES.policyBlock, 'APPROVAL BLOCKED: field=candidateArtifactDigest contains a secret sentinel [REDACTED]');
  }

  const planned = planManifest({
    manifest: resolved.manifest,
    spawn: boundaries.spawn,
    registry: boundaries.registry
  });
  if (!planned.ok) return failure(planned.exitCode, planned.error);
  if (!planned.operations.some((operation) => operation.executable)) {
    return failure(EXIT_CODES.userActionRequired, 'BATCH RUN NEEDS USER ACTION: plan has no executable operations to approve');
  }

  const now = (deps.now ?? (() => new Date()))();
  for (const operation of planned.operations) {
    if (!operation.executable) continue;
    const gate = authorizeWrite({
      manifestHash: planned.manifestHash,
      operation: operation.catalogId,
      candidateArtifactDigest,
      capability,
      plan: planned,
      destructiveActionConfirmed: false,
      now,
      spawn: boundaries.spawn,
      registry: boundaries.registry
    });
    if (!gate.ok) return failure(gate.exitCode, gate.error);
  }

  return { plan: planned, source: resolved.source, candidateArtifactDigest };
}

interface PreparedBatchRun {
  readonly base: RouteContext;
  readonly approved?: ApprovedPlan;
  readonly handle?: StoreHandle;
  readonly runId?: string;
  readonly calls: string[];
}

/**
 * Shared approval and durable-state preparation. Both the PENDING facade and
 * the opt-in executor path run this before any side effect, so a rejected
 * request performs zero store writes (including schema creation).
 */
function prepareBatchRun(args: readonly string[], deps: SchedulerEdgeDeps): PreparedBatchRun {
  const calls = deps.calls ?? [];
  const boundaryFailure = assertShape(args, ['batch', 'run']) ?? secretArgFailure(args);
  if (boundaryFailure !== undefined) {
    return {
      base: { batchRunInputsError: boundaryFailure.detail, batchRunInputsExitCode: boundaryFailure.exitCode, schedulerCalls: calls },
      calls
    };
  }
  const stateFailure = checkStateFile(deps);
  if (stateFailure !== undefined) {
    return {
      base: { batchRunInputsError: stateFailure.detail, batchRunInputsExitCode: stateFailure.exitCode, schedulerCalls: calls },
      calls
    };
  }
  let approved: ApprovedPlan | EdgeFailure;
  try {
    approved = validateApproval(deps.approval, deps, recordingBoundaries(deps, calls));
  } catch (error) {
    approved = failure(EXIT_CODES.operationalFailure, errorDetail(error));
  }
  if ('exitCode' in approved) {
    return {
      base: { batchRunInputsError: approved.detail, batchRunInputsExitCode: approved.exitCode, schedulerCalls: calls },
      calls
    };
  }
  const handle = openWritableStore(deps);
  if ('exitCode' in handle) {
    return {
      base: { batchRunInputsError: handle.detail, batchRunInputsExitCode: handle.exitCode, schedulerCalls: calls },
      calls
    };
  }
  try {
    const runId = deps.runId ?? `run-${randomUUID()}`;
    if (containsSecret(runId)) {
      return {
        base: {
          batchRunInputsError: failure(EXIT_CODES.policyBlock, 'SCHEDULER SECRET BOUNDARY: runId contains a secret sentinel [REDACTED]').detail,
          batchRunInputsExitCode: EXIT_CODES.policyBlock,
          schedulerCalls: calls,
          disposeSchedulerBackend: handle.dispose
        },
        calls
      };
    }
    const operations = [...approved.plan.operations].sort((a, b) => a.resolvedOrder - b.resolvedOrder);
    handle.store.createRun({
      runId,
      batchId: approved.plan.manifest.batchId,
      manifestHash: approved.plan.manifestHash,
      registryUrl: approved.plan.manifest.registry.url,
      account: approved.plan.manifest.registry.account
    });
    for (const operation of operations) {
      handle.store.appendOperation({
        runId,
        operationId: operation.id,
        catalogId: operation.catalogId,
        ...(operation.package === undefined ? {} : { packageName: operation.package }),
        riskClass: operation.riskClass,
        dependsOn: operation.dependsOn,
        isRepeatable: operation.riskClass === 'read-only',
        executable: operation.executable
      });
      if (operation.riskClass !== 'read-only') {
        handle.store.setOperationExpectedDigest(runId, operation.id, approved.candidateArtifactDigest);
      }
    }
    handle.store.recordEnvironmentSnapshot({
      runId,
      manifestHash: approved.plan.manifestHash,
      detail: JSON.stringify({
        batchId: approved.plan.manifest.batchId,
        account: approved.plan.manifest.registry.account,
        operationCount: operations.length,
        catalogIds: operations.map((operation) => operation.catalogId)
      })
    });
    return { base: { schedulerCalls: calls, disposeSchedulerBackend: handle.dispose }, approved, handle, runId, calls };
  } catch (error) {
    return {
      base: {
        batchRunInputsError: failure(EXIT_CODES.operationalFailure, errorDetail(error)).detail,
        batchRunInputsExitCode: EXIT_CODES.operationalFailure,
        schedulerCalls: calls,
        disposeSchedulerBackend: handle.dispose
      },
      calls
    };
  }
}

/** Default CLI path: prepares a durable local run only; realExecution stays PENDING. */
export function createBatchRunRouteContext(
  args: readonly string[],
  deps: SchedulerEdgeDeps = {}
): RouteContext {
  const prepared = prepareBatchRun(args, deps);
  if (prepared.approved === undefined || prepared.handle === undefined || prepared.runId === undefined) {
    return prepared.base;
  }
  const report: BatchRunReport = {
    runId: prepared.runId,
    batchId: prepared.approved.plan.manifest.batchId,
    manifestHash: prepared.approved.plan.manifestHash,
    durableStatus: prepared.handle.store.getRun(prepared.runId)?.status ?? 'prepared',
    realExecution: 'PENDING',
    writes: 0,
    manualGate: 'PENDING',
    operationCount: prepared.approved.plan.operations.length
  };
  return {
    ...prepared.base,
    batchRunInputs: { approvalSource: prepared.approved.source },
    batchRunResult: report
  };
}

export interface BatchRunExecDeps extends SchedulerEdgeDeps {
  /** Bounded executor injected by the CLI edge; never selected in this module. */
  readonly executor: OperationExecutor;
  readonly executionMode: 'recorded' | 'real-local';
  readonly clock?: SchedulerClock;
  /**
   * Optional read-only Registry read-back boundary. Absent keeps the reconcile
   * seam fail-closed (`{ applied:false }`), so no read of a live Registry is
   * implied. When supplied it may only ever read (see registry-read-boundary).
   */
  readonly reconcile?: (query: RegistryReconcileQuery) => RegistryReconcileVerdict;
}

/**
 * Opt-in CLI path: drives a real BatchScheduler with the injected bounded
 * executor. Only read-only catalog shapes can execute; every write stays a
 * manual gate. The reconcile boundary is fail-closed by default (`applied:false`);
 * a caller may inject a read-only boundary that can only ever read.
 */
export async function createBatchRunWithExecutorContext(
  args: readonly string[],
  deps: BatchRunExecDeps
): Promise<RouteContext> {
  const prepared = prepareBatchRun(args, deps);
  if (prepared.approved === undefined || prepared.handle === undefined || prepared.runId === undefined) {
    return prepared.base;
  }
  const runId = prepared.runId;
  try {
    const clock: SchedulerClock = deps.clock ?? {
      now: (): number => Date.now(),
      sleep: (ms: number): Promise<void> => new Promise<void>((resolve) => { setTimeout(resolve, ms); })
    };
    const packageVersions = new Map(
      prepared.approved.plan.manifest.packages.map((item) => [item.identity.name, item.identity.version])
    );
    const executor: OperationExecutor = {
      execute: (request) => {
        const expectedVersion = request.packageName === undefined
          ? undefined
          : packageVersions.get(request.packageName);
        return deps.executor.execute({
          ...request,
          ...(expectedVersion === undefined ? {} : { expectedVersion })
        });
      }
    };
    const scheduler = new BatchScheduler({
      store: prepared.handle.store,
      executor,
      clock,
      registry: { reconcile: deps.reconcile ?? (() => ({ applied: false })) }
    });
    await scheduler.startPrepared(runId, prepared.approved.plan);
    const status = scheduler.status(runId);
    const report: BatchRunReport = {
      runId,
      batchId: prepared.approved.plan.manifest.batchId,
      manifestHash: prepared.approved.plan.manifestHash,
      durableStatus: status?.status ?? 'completed',
      realExecution: deps.executionMode === 'real-local' ? 'local-process' : 'recorded-process',
      writes: 0,
      manualGate: 'PENDING',
      operationCount: prepared.approved.plan.operations.length
    };
    return {
      ...prepared.base,
      batchRunInputs: { approvalSource: prepared.approved.source },
      batchRunResult: report
    };
  } catch (error) {
    return {
      ...prepared.base,
      batchRunInputsError: failure(EXIT_CODES.operationalFailure, errorDetail(error)).detail,
      batchRunInputsExitCode: EXIT_CODES.operationalFailure
    };
  }
}

function lookupRun(
  store: SchedulerStore,
  runId: string
): { store: ReturnType<SchedulerStore['getRun']>; failure?: EdgeFailure } {
  try {
    return { store: store.getRun(runId) };
  } catch (error) {
    return { store: undefined, failure: failure(EXIT_CODES.policyBlock, errorDetail(error)) };
  }
}

function nonRepeatableOperations(store: SchedulerStore, runId: string): Array<{ operationId: string; state: string }> {
  return store.getOperations(runId)
    .filter((operation) => !operation.isRepeatable && !isTerminalOpState(operation.state))
    .map((operation) => ({ operationId: operation.operationId, state: operation.state }));
}

/** Reports durable reconciliation state without retrying or claiming remote success. */
export function createResumeRouteContext(
  args: readonly string[],
  deps: SchedulerEdgeDeps = {}
): RouteContext {
  const calls = deps.calls ?? [];
  const boundaryFailure = assertIdShape(args, 'resume') ?? secretArgFailure(args);
  if (boundaryFailure !== undefined) {
    return { resumeInputsError: boundaryFailure.detail, resumeInputsExitCode: boundaryFailure.exitCode, schedulerCalls: calls };
  }
  const handle = openWritableStore(deps);
  if ('exitCode' in handle) {
    return { resumeInputsError: handle.detail, resumeInputsExitCode: handle.exitCode, schedulerCalls: calls };
  }
  const runId = args[1] as string;
  const lookup = lookupRun(handle.store, runId);
  if (lookup.failure !== undefined || lookup.store === undefined) {
    const detail = lookup.failure?.detail ?? 'RESUME USAGE ERROR: unknown run id [REDACTED]';
    return {
      resumeInputs: { runId: '[REDACTED]' },
      resumeInputsError: detail,
      resumeInputsExitCode: lookup.failure?.exitCode ?? EXIT_CODES.usageError,
      schedulerCalls: calls,
      disposeSchedulerBackend: handle.dispose
    };
  }
  const run = lookup.store;
  if (run.status === 'cancelled' || run.status === 'running') {
    return {
      resumeInputs: { runId: redact(runId) },
      resumeInputsError: `RESUME USAGE ERROR: run ${run.status} cannot be resumed from the public CLI`,
      resumeInputsExitCode: EXIT_CODES.usageError,
      schedulerCalls: calls,
      disposeSchedulerBackend: handle.dispose
    };
  }

  try {
    const decisions: SchedulerReconciliationView[] = [];
    if (run.status !== 'quarantined' && run.status !== 'completed') {
      for (const operation of handle.store.getOperations(runId)) {
        if (operation.state === 'EXECUTING' || operation.state === 'VERIFYING') {
          handle.store.transitionOperation(
            runId,
            operation.operationId,
            'UNKNOWN_OUTCOME',
            'restart: outcome after a possible write is unresolved; reconciliation required before retry'
          );
        }
      }
      for (const operation of handle.store.getOperations(runId)) {
        if (operation.state !== 'UNKNOWN_OUTCOME') continue;
        if (FINAL_RECONCILE_VERDICTS.includes(operation.reconcileVerdict ?? '')) continue;
        const query: RegistryReconcileQuery = {
          runId,
          operationId: operation.operationId,
          packageName: operation.packageName ?? '',
          catalogId: operation.catalogId,
          ...(operation.expectedDigest === undefined ? {} : { expectedDigest: operation.expectedDigest })
        };
        let verdict: RegistryReconcileVerdict;
        try {
          const boundary = deps.reconcile ?? deps.registry?.reconcile;
          if (boundary === undefined) throw new Error('registry read-back boundary is unavailable');
          verdict = boundary(query);
        } catch {
          handle.store.setOperationReconcileVerdict(runId, operation.operationId, 'unavailable');
          decisions.push({
            operationId: operation.operationId,
            reconciled: false,
            verdict: 'registry-unavailable',
            resultState: 'UNKNOWN_OUTCOME'
          });
          continue;
        }
        if (!verdict.applied) {
          handle.store.setOperationReconcileVerdict(runId, operation.operationId, 'not-applied');
          decisions.push({
            operationId: operation.operationId,
            reconciled: true,
            verdict: 'not-applied',
            resultState: 'UNKNOWN_OUTCOME'
          });
          continue;
        }
        if (!verdict.digestMatch) {
          handle.store.transitionOperation(
            runId,
            operation.operationId,
            'POSTCONDITION_MISMATCH',
            'reconciled: registry read-back digest differs from the approved digest; no retry'
          );
          handle.store.setOperationReconcileVerdict(runId, operation.operationId, 'applied-digest-mismatch');
          handle.store.setRunStatus(runId, 'quarantined');
          decisions.push({
            operationId: operation.operationId,
            reconciled: true,
            verdict: 'applied-digest-mismatch',
            resultState: 'POSTCONDITION_MISMATCH'
          });
          break;
        }
        handle.store.transitionOperation(runId, operation.operationId, 'VERIFYING', 'reconciled: approved digest confirmed');
        handle.store.transitionOperation(
          runId,
          operation.operationId,
          'SUCCEEDED',
          'reconciled from UNKNOWN_OUTCOME via registry read-back; no re-execution'
        );
        handle.store.setOperationReconcileVerdict(runId, operation.operationId, 'applied-verified');
        decisions.push({
          operationId: operation.operationId,
          reconciled: true,
          verdict: 'applied-verified',
          resultState: 'SUCCEEDED'
        });
      }
    }

    const pending = decisions.some(
      (decision) => decision.verdict === 'not-applied' || decision.verdict === 'registry-unavailable'
    );
    const remaining = nonRepeatableOperations(handle.store, runId);
    const requiresConfirmation = pending || remaining.length > 0;
    const current = handle.store.getRun(runId);
    if (
      requiresConfirmation
      && current !== undefined
      && ['prepared', 'interrupted', 'awaiting-confirmation', 'failed'].includes(current.status)
    ) {
      handle.store.setRunStatus(runId, 'awaiting-confirmation');
    }
    const report: SchedulerResumeReport = {
      runId,
      runStatus: handle.store.getRun(runId)?.status ?? run.status,
      requiresConfirmation,
      reconciliation: decisions,
      nonRepeatableOperations: remaining
    };
    return {
      resumeInputs: { runId: redact(runId) },
      resumeResult: report,
      schedulerCalls: calls,
      disposeSchedulerBackend: handle.dispose
    };
  } catch (error) {
    return {
      resumeInputs: { runId: redact(runId) },
      resumeInputsError: failure(EXIT_CODES.operationalFailure, errorDetail(error)).detail,
      resumeInputsExitCode: EXIT_CODES.operationalFailure,
      schedulerCalls: calls,
      disposeSchedulerBackend: handle.dispose
    };
  }
}

/** Stops queued local operations without claiming any rollback of prior writes. */
export function createCancelRouteContext(
  args: readonly string[],
  deps: SchedulerEdgeDeps = {}
): RouteContext {
  const calls = deps.calls ?? [];
  const boundaryFailure = assertIdShape(args, 'cancel') ?? secretArgFailure(args);
  if (boundaryFailure !== undefined) {
    return { cancelInputsError: boundaryFailure.detail, cancelInputsExitCode: boundaryFailure.exitCode, schedulerCalls: calls };
  }
  const handle = openWritableStore(deps);
  if ('exitCode' in handle) {
    return { cancelInputsError: handle.detail, cancelInputsExitCode: handle.exitCode, schedulerCalls: calls };
  }
  const runId = args[1] as string;
  const lookup = lookupRun(handle.store, runId);
  if (lookup.failure !== undefined || lookup.store === undefined) {
    return {
      cancelInputs: { runId: '[REDACTED]' },
      cancelInputsError: lookup.failure?.detail ?? 'CANCEL USAGE ERROR: unknown run id [REDACTED]',
      cancelInputsExitCode: lookup.failure?.exitCode ?? EXIT_CODES.usageError,
      schedulerCalls: calls,
      disposeSchedulerBackend: handle.dispose
    };
  }
  const forbidden = ['completed', 'cancelled', 'quarantined'];
  if (forbidden.includes(lookup.store.status)) {
    return {
      cancelInputs: { runId: redact(runId) },
      cancelInputsError: `CANCEL USAGE ERROR: run ${lookup.store.status} cannot be cancelled from the public CLI`,
      cancelInputsExitCode: EXIT_CODES.usageError,
      schedulerCalls: calls,
      disposeSchedulerBackend: handle.dispose
    };
  }

  try {
    const skipped: string[] = [];
    const untouched: Array<{ operationId: string; state: string }> = [];
    for (const operation of handle.store.getOperations(runId)) {
      if ((BEFORE_WRITE_STATES as readonly string[]).includes(operation.state)) {
        handle.store.transitionOperation(
          runId,
          operation.operationId,
          'SKIPPED',
          'cancelled before start; no remote write implied'
        );
        skipped.push(operation.operationId);
      } else if (!isTerminalOpState(operation.state)) {
        untouched.push({ operationId: operation.operationId, state: operation.state });
      }
    }
    handle.store.setRunStatus(runId, 'cancelled');
    const report: SchedulerCancelReport = {
      runId,
      runStatus: handle.store.getRun(runId)?.status ?? 'cancelled',
      skippedOperations: skipped,
      untouchedOperations: untouched
    };
    return {
      cancelInputs: { runId: redact(runId) },
      cancelResult: report,
      schedulerCalls: calls,
      disposeSchedulerBackend: handle.dispose
    };
  } catch (error) {
    return {
      cancelInputs: { runId: redact(runId) },
      cancelInputsError: failure(EXIT_CODES.operationalFailure, errorDetail(error)).detail,
      cancelInputsExitCode: EXIT_CODES.operationalFailure,
      schedulerCalls: calls,
      disposeSchedulerBackend: handle.dispose
    };
  }
}
