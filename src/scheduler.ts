// SPDX-License-Identifier: GPL-3.0-or-later
import { randomBytes } from 'node:crypto';
import { EXIT_CODES } from './exit-codes.js';
import { NPM_COMMAND_CATALOG, type NpmCommandCatalogEntry } from './npm-exec.js';
import { redact } from './redact.js';
import type { ManifestPlan } from './manifest.js';
import {
  SchedulerStore,
  type OperationRecord,
  type RunStatus
} from './scheduler-store.js';
import {
  isTerminalOpState,
  type OpState
} from './scheduler-state.js';

export const DEFAULT_TRUST_SPACING_MS = 2000;
export const DEFAULT_READ_ONLY_CONCURRENCY = 2;

export class SchedulerUsageError extends Error {
  public readonly exitCode: number;

  public constructor(message: string) {
    super(`SCHEDULER USAGE ERROR: ${message}`);
    this.name = 'SchedulerUsageError';
    this.exitCode = EXIT_CODES.usageError;
  }
}

export class RegistryUnavailableError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'RegistryUnavailableError';
  }
}

export interface SchedulerClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface RegistryReconcileQuery {
  runId: string;
  operationId: string;
  packageName: string;
  catalogId: string;
  expectedDigest?: string;
}

export type RegistryReconcileVerdict =
  | { applied: true; digestMatch: true; observedDigest: string }
  | { applied: true; digestMatch: false; observedDigest: string }
  | { applied: false };

export interface RegistryReadBoundary {
  reconcile(query: RegistryReconcileQuery): RegistryReconcileVerdict;
}

export type ExecutorOutcome =
  | 'succeeded'
  | 'failed'
  | 'unknown'
  | 'needsUserAction'
  | 'blockedByPolicy';

export interface ExecuteRequest {
  runId: string;
  operationId: string;
  catalogId: string;
  packageName?: string;
  riskClass: string;
  attempt: number;
  expectedDigest?: string;
  /** Version frozen in the manifest for this package; supplied at the CLI edge. */
  expectedVersion?: string;
}

export interface ExecuteResult {
  outcome: ExecutorOutcome;
  summary?: string;
  digest?: string;
}

export interface OperationExecutor {
  execute(request: ExecuteRequest): Promise<ExecuteResult>;
}

export interface ReconciliationDecision {
  operationId: string;
  reconciled: boolean;
  verdict: 'applied-verified' | 'applied-digest-mismatch' | 'not-applied' | 'registry-unavailable';
  resultState: OpState;
}

export interface ResumeReport {
  runId: string;
  continued: boolean;
  requiresConfirmation: boolean;
  runStatus: string;
  reconciliation: ReconciliationDecision[];
  nonRepeatableOperations: Array<{ operationId: string; state: OpState }>;
}

export interface CancelReport {
  runId: string;
  skippedOperations: string[];
  untouchedOperations: Array<{ operationId: string; state: OpState }>;
  runStatus: string;
}

export interface RunStatusReport {
  runId: string;
  batchId: string;
  manifestHash: string;
  registryUrl: string;
  account: string;
  status: string;
  operations: Array<{
    operationId: string;
    catalogId: string;
    state: OpState;
    attempts: number;
    note?: string;
  }>;
}

export interface StartRunResult {
  runId: string;
}

export interface StartOptions {
  expectedDigests?: Readonly<Record<string, string>>;
}

export interface ResumeOptions {
  confirmResume?: boolean;
}

export interface BatchSchedulerDeps {
  store: SchedulerStore;
  executor: OperationExecutor;
  clock: SchedulerClock;
  registry: RegistryReadBoundary;
  catalog?: readonly NpmCommandCatalogEntry[];
  readOnlyConcurrency?: number;
  trustSpacingMs?: number;
}

const BEFORE_WRITE_STATES: readonly OpState[] = [
  'DISCOVERED',
  'PREFLIGHT_OK',
  'AUTH_PENDING',
  'AUTHENTICATED'
];

type DriveOutcome = 'continue' | 'halt' | 'quarantined';

export class BatchScheduler {
  private readonly store: SchedulerStore;
  private readonly executor: OperationExecutor;
  private readonly clock: SchedulerClock;
  private readonly registry: RegistryReadBoundary;
  private readonly catalogById: Map<string, NpmCommandCatalogEntry>;
  private readonly readOnlyConcurrency: number;
  private readonly trustSpacingMs: number;
  private readonly cancelledRuns = new Set<string>();

  public constructor(deps: BatchSchedulerDeps) {
    this.store = deps.store;
    this.executor = deps.executor;
    this.clock = deps.clock;
    this.registry = deps.registry;
    this.catalogById = new Map((deps.catalog ?? NPM_COMMAND_CATALOG).map((entry) => [entry.id, entry]));
    this.readOnlyConcurrency = deps.readOnlyConcurrency ?? DEFAULT_READ_ONLY_CONCURRENCY;
    this.trustSpacingMs = deps.trustSpacingMs ?? DEFAULT_TRUST_SPACING_MS;
  }

  /** Creates a durable run with a stable queryable run ID but does not execute anything. */
  public async prepare(plan: ManifestPlan, options: StartOptions = {}): Promise<StartRunResult> {
    const runId = `run-${randomBytes(8).toString('hex')}`;
    this.store.createRun({
      runId,
      batchId: plan.manifest.batchId,
      manifestHash: plan.manifestHash,
      registryUrl: plan.manifest.registry.url,
      account: plan.manifest.registry.account
    });
    const ordered = [...plan.operations].sort((a, b) => a.resolvedOrder - b.resolvedOrder);
    for (const operation of ordered) {
      this.store.appendOperation({
        runId,
        operationId: operation.id,
        catalogId: operation.catalogId,
        ...(operation.package === undefined ? {} : { packageName: operation.package }),
        riskClass: operation.riskClass,
        dependsOn: operation.dependsOn,
        // Only a read-only operation is safely repeatable. A state-changing
        // write may have landed before the process died, so resuming it without
        // reconciliation is exactly the blind retry this scheduler must avoid.
        isRepeatable: operation.riskClass === 'read-only',
        executable: operation.executable
      });
      const digest = options.expectedDigests?.[operation.id];
      if (digest !== undefined) {
        this.store.setOperationExpectedDigest(runId, operation.id, digest);
      }
    }
    this.store.recordEnvironmentSnapshot({
      runId,
      manifestHash: plan.manifestHash,
      detail: JSON.stringify({
        batchId: plan.manifest.batchId,
        account: plan.manifest.registry.account,
        registryUrl: plan.manifest.registry.url,
        operationCount: ordered.length,
        catalogIds: ordered.map((operation) => operation.catalogId)
      })
    });
    return { runId };
  }

  public async start(plan: ManifestPlan, options: StartOptions = {}): Promise<StartRunResult> {
    const { runId } = await this.prepare(plan, options);
    return this.startPrepared(runId, plan);
  }

  /**
   * Execute a run whose manifest, operation rows and approvals were already
   * persisted by the synchronous CLI edge. Refuse any mismatched or started
   * record set instead of creating a second run and losing its expected digests.
   */
  public async startPrepared(runId: string, plan: ManifestPlan): Promise<StartRunResult> {
    const run = this.store.getRun(runId);
    if (
      run === undefined ||
      run.status !== 'prepared' ||
      run.batchId !== plan.manifest.batchId ||
      run.manifestHash !== plan.manifestHash ||
      run.registryUrl !== plan.manifest.registry.url ||
      run.account !== plan.manifest.registry.account
    ) {
      throw new SchedulerUsageError('prepared run does not match the approved manifest');
    }

    const planned = [...plan.operations].sort((a, b) => a.resolvedOrder - b.resolvedOrder);
    const stored = this.store.getOperations(runId);
    if (stored.length !== planned.length) {
      throw new SchedulerUsageError('prepared run operation count does not match the approved manifest');
    }
    const storedById = new Map(stored.map((operation) => [operation.operationId, operation]));
    for (const operation of planned) {
      const record = storedById.get(operation.id);
      if (
        record === undefined ||
        record.state !== 'DISCOVERED' ||
        record.attempts !== 0 ||
        record.catalogId !== operation.catalogId ||
        record.packageName !== operation.package ||
        record.riskClass !== operation.riskClass ||
        record.executable !== operation.executable ||
        record.isRepeatable !== (operation.riskClass === 'read-only') ||
        record.dependsOn.length !== operation.dependsOn.length ||
        record.dependsOn.some((dependency, index) => dependency !== operation.dependsOn[index])
      ) {
        throw new SchedulerUsageError(`prepared operation does not match the approved manifest: ${operation.id}`);
      }
    }

    this.store.setRunStatus(runId, 'running');
    await this.drive(runId);
    return { runId };
  }

  public status(runId: string): RunStatusReport | undefined {
    const run = this.store.getRun(runId);
    if (run === undefined) return undefined;
    const operations = this.store.getOperations(runId);
    return {
      runId,
      batchId: run.batchId,
      manifestHash: run.manifestHash,
      registryUrl: run.registryUrl,
      account: run.account,
      status: run.status,
      operations: operations.map((operation) => ({
        operationId: operation.operationId,
        catalogId: operation.catalogId,
        state: operation.state,
        attempts: operation.attempts,
        ...(operation.stateNote === undefined ? {} : { note: operation.stateNote })
      }))
    };
  }

  public async resume(runId: string, options: ResumeOptions = {}): Promise<ResumeReport> {
    const run = this.store.getRun(runId);
    if (run === undefined) throw new SchedulerUsageError(`unknown run ${runId}`);
    if (run.status === 'cancelled') {
      throw new SchedulerUsageError(`run ${runId} is cancelled and cannot be resumed`);
    }
    if (run.status === 'running') {
      throw new SchedulerUsageError(
        `run ${runId} is actively running; resuming it would normalize in-flight operations and corrupt the trajectory`
      );
    }
    if (run.status === 'quarantined') {
      return {
        runId,
        continued: false,
        requiresConfirmation: false,
        runStatus: 'quarantined',
        reconciliation: [],
        nonRepeatableOperations: this.listNonRepeatable(runId)
      };
    }
    if (run.status === 'completed') {
      return {
        runId,
        continued: false,
        requiresConfirmation: false,
        runStatus: 'completed',
        reconciliation: [],
        nonRepeatableOperations: []
      };
    }

    // Restart normalization: any state after a possible write becomes UNKNOWN_OUTCOME.
    for (const operation of this.store.getOperations(runId)) {
      if (operation.state === 'EXECUTING' || operation.state === 'VERIFYING') {
        this.store.transitionOperation(
          runId,
          operation.operationId,
          'UNKNOWN_OUTCOME',
          'restart: outcome after a possible write is unresolved; reconciliation required before retry'
        );
      }
    }

    const reconciliation: ReconciliationDecision[] = [];
    for (const operation of this.store.getOperations(runId)) {
      if (operation.state !== 'UNKNOWN_OUTCOME') continue;
      if (operation.reconcileVerdict === 'not-applied' || operation.reconcileVerdict === 'applied-verified') {
        continue; // already reconciled during an earlier resume
      }
      let verdict: RegistryReconcileVerdict;
      try {
        verdict = this.registry.reconcile({
          runId,
          operationId: operation.operationId,
          packageName: operation.packageName ?? '',
          catalogId: operation.catalogId,
          ...(operation.expectedDigest === undefined ? {} : { expectedDigest: operation.expectedDigest })
        });
      } catch {
        this.store.setOperationReconcileVerdict(runId, operation.operationId, 'unavailable');
        reconciliation.push({
          operationId: operation.operationId,
          reconciled: false,
          verdict: 'registry-unavailable',
          resultState: 'UNKNOWN_OUTCOME'
        });
        continue;
      }
      if (!verdict.applied) {
        this.store.setOperationReconcileVerdict(runId, operation.operationId, 'not-applied');
        reconciliation.push({
          operationId: operation.operationId,
          reconciled: true,
          verdict: 'not-applied',
          resultState: 'UNKNOWN_OUTCOME'
        });
        continue;
      }
      if (verdict.digestMatch === false) {
        this.store.transitionOperation(
          runId,
          operation.operationId,
          'POSTCONDITION_MISMATCH',
          `reconciled: registry read-back shows applied tarball digest ${verdict.observedDigest} differs from the approved digest`
        );
        this.store.setOperationReconcileVerdict(runId, operation.operationId, 'applied-digest-mismatch');
        this.quarantineRun(runId, operation.operationId);
        reconciliation.push({
          operationId: operation.operationId,
          reconciled: true,
          verdict: 'applied-digest-mismatch',
          resultState: 'POSTCONDITION_MISMATCH'
        });
        break;
      }
      this.store.transitionOperation(
        runId,
        operation.operationId,
        'VERIFYING',
        'reconciled: registry digest matches the approved value'
      );
      this.store.transitionOperation(
        runId,
        operation.operationId,
        'SUCCEEDED',
        'reconciled from UNKNOWN_OUTCOME via registry read-back; no re-execution'
      );
      this.store.setOperationReconcileVerdict(runId, operation.operationId, 'applied-verified');
      const verifiedEntry = this.catalogById.get(operation.catalogId);
      if (verifiedEntry?.family === 'trust' && operation.packageName !== undefined) {
        // The trust write DID land (registry-confirmed); anchor the spacing clock at now.
        this.store.recordTrustConfig({
          runId,
          packageName: operation.packageName,
          appliedAt: new Date(this.clock.now()).toISOString()
        });
      }
      reconciliation.push({
        operationId: operation.operationId,
        reconciled: true,
        verdict: 'applied-verified',
        resultState: 'SUCCEEDED'
      });
    }

    const nonRepeatable = this.listNonRepeatable(runId);
    const pendingDecision = reconciliation.some(
      (decision) => decision.verdict === 'not-applied' || decision.verdict === 'registry-unavailable'
    );
    if ((pendingDecision || nonRepeatable.length > 0) && options.confirmResume !== true) {
      this.setRunStatusIfActive(runId, 'awaiting-confirmation');
      return {
        runId,
        continued: false,
        requiresConfirmation: true,
        runStatus: 'awaiting-confirmation',
        reconciliation,
        nonRepeatableOperations: nonRepeatable
      };
    }

    this.setRunStatusIfActive(runId, 'running');
    await this.drive(runId);
    const finalStatus = this.store.getRun(runId)?.status ?? 'interrupted';
    return {
      runId,
      continued: true,
      requiresConfirmation: false,
      runStatus: finalStatus,
      reconciliation,
      nonRepeatableOperations: nonRepeatable
    };
  }

  public async cancel(runId: string): Promise<CancelReport> {
    const run = this.store.getRun(runId);
    if (run === undefined) throw new SchedulerUsageError(`unknown run ${runId}`);
    if (run.status === 'completed' || run.status === 'cancelled') {
      throw new SchedulerUsageError(`run ${runId} is ${run.status} and cannot be cancelled`);
    }
    if (run.status === 'quarantined') {
      throw new SchedulerUsageError(
        `run ${runId} is quarantined; explicit user-directed remediation is required instead of cancellation`
      );
    }
    this.cancelledRuns.add(runId);
    const skipped: string[] = [];
    const untouched: Array<{ operationId: string; state: OpState }> = [];
    for (const operation of this.store.getOperations(runId)) {
      if ((BEFORE_WRITE_STATES as readonly string[]).includes(operation.state)) {
        this.store.transitionOperation(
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
    this.store.setRunStatus(runId, 'cancelled');
    return { runId, skippedOperations: skipped, untouchedOperations: untouched, runStatus: 'cancelled' };
  }

  private listNonRepeatable(runId: string): Array<{ operationId: string; state: OpState }> {
    return this.store
      .getOperations(runId)
      .filter((operation) => !operation.isRepeatable && !isTerminalOpState(operation.state))
      .map((operation) => ({ operationId: operation.operationId, state: operation.state }));
  }

  private setRunStatusIfActive(runId: string, status: RunStatus): void {
    const run = this.store.getRun(runId);
    if (run === undefined) return;
    if (['prepared', 'interrupted', 'awaiting-confirmation', 'failed'].includes(run.status)) {
      this.store.setRunStatus(runId, status);
    }
  }

  private setRunStatusIfRunning(runId: string, status: RunStatus): void {
    const run = this.store.getRun(runId);
    if (run?.status === 'running') {
      this.store.setRunStatus(runId, status);
    }
  }

  private isEligible(operation: OperationRecord, byId: Map<string, OperationRecord>): boolean {
    if (!operation.executable) return false;
    if (isTerminalOpState(operation.state)) return false;
    const startable =
      operation.state === 'DISCOVERED' ||
      operation.state === 'PREFLIGHT_OK' ||
      operation.state === 'AUTH_PENDING' ||
      operation.state === 'AUTHENTICATED' ||
      operation.state === 'UNKNOWN_OUTCOME';
    if (!startable) return false;
    if (operation.state === 'UNKNOWN_OUTCOME' && operation.reconcileVerdict !== 'not-applied') {
      return false; // never re-execute an unreconciled UNKNOWN_OUTCOME
    }
    for (const dependency of operation.dependsOn) {
      const dependencyState = byId.get(dependency)?.state;
      if (dependencyState !== 'SUCCEEDED' && dependencyState !== 'SKIPPED') return false;
    }
    return true;
  }

  private async drive(runId: string): Promise<void> {
    for (;;) {
      if (this.cancelledRuns.has(runId)) return;
      const run = this.store.getRun(runId);
      if (run === undefined || run.status === 'quarantined' || run.status === 'cancelled') return;
      const operations = this.store.getOperations(runId);
      for (const operation of operations) {
        if (!operation.executable && operation.state === 'DISCOVERED') {
          this.store.transitionOperation(
            runId,
            operation.operationId,
            'SKIPPED',
            'planned-only: catalog marks this operation unsupported'
          );
        }
      }
      const byId = new Map(operations.map((operation) => [operation.operationId, operation]));
      const eligible = operations.filter((operation) => this.isEligible(operation, byId));
      const writes = eligible.filter((operation) => operation.riskClass !== 'read-only');
      const reads = eligible.filter((operation) => operation.riskClass === 'read-only');
      if (writes.length > 0) {
        const outcome = await this.executeOne(runId, writes[0] as OperationRecord);
        if (outcome !== 'continue') return;
        continue;
      }
      if (reads.length > 0) {
        const batch = reads.slice(0, this.readOnlyConcurrency);
        const outcomes = await Promise.all(batch.map((operation) => this.executeOne(runId, operation)));
        if (outcomes.some((outcome) => outcome !== 'continue')) return;
        continue;
      }
      break;
    }
    this.finalize(runId);
  }

  private async executeOne(runId: string, record: OperationRecord): Promise<DriveOutcome> {
    const entry = this.catalogById.get(record.catalogId);
    const requiresCeremony = entry?.auth === 'native-oidc';
    let state = record.state;
    if (state === 'DISCOVERED') {
      this.store.transitionOperation(runId, record.operationId, 'PREFLIGHT_OK');
      state = 'PREFLIGHT_OK';
    }
    if (state === 'PREFLIGHT_OK' && requiresCeremony) {
      this.store.transitionOperation(runId, record.operationId, 'AUTH_PENDING');
      this.store.transitionOperation(runId, record.operationId, 'AUTHENTICATED');
      state = 'AUTHENTICATED';
    } else if (state === 'AUTH_PENDING') {
      this.store.transitionOperation(runId, record.operationId, 'AUTHENTICATED');
      state = 'AUTHENTICATED';
    }
    if (state === 'UNKNOWN_OUTCOME') {
      this.store.transitionOperation(runId, record.operationId, 'EXECUTING', 'reconciled not-applied; resuming');
    } else if (state === 'PREFLIGHT_OK' || state === 'AUTHENTICATED') {
      this.store.transitionOperation(runId, record.operationId, 'EXECUTING');
    } else {
      throw new SchedulerUsageError(`cannot start operation ${record.operationId} from state ${state}`);
    }

    // FR-13: trust operations are separated by >= 2s per package via the injected clock.
    if (entry?.family === 'trust' && record.packageName !== undefined) {
      const last = this.store.latestTrustAppliedAt(record.packageName);
      if (last !== undefined) {
        const elapsed = this.clock.now() - Date.parse(last);
        const delay = this.trustSpacingMs - elapsed;
        if (delay > 0) await this.clock.sleep(delay);
      }
    }

    const current = this.store.getOperation(runId, record.operationId);
    let result: ExecuteResult;
    try {
      result = await this.executor.execute({
        runId,
        operationId: record.operationId,
        catalogId: record.catalogId,
        ...(record.packageName === undefined ? {} : { packageName: record.packageName }),
        riskClass: record.riskClass,
        attempt: current?.attempts ?? 1,
        ...(record.expectedDigest === undefined ? {} : { expectedDigest: record.expectedDigest })
      });
    } catch (error) {
      // Unexpected executor failure models a killed process: a write MAY have started,
      // so the outcome is unresolved until reconciled.
      const message = error instanceof Error ? error.message : String(error);
      if (entry?.family === 'trust' && record.packageName !== undefined) {
        // Conservative spacing anchor: a trust write may have landed; assume it did.
        this.store.recordTrustConfig({
          runId,
          packageName: record.packageName,
          appliedAt: new Date(this.clock.now()).toISOString()
        });
      }
      this.store.transitionOperation(
        runId,
        record.operationId,
        'UNKNOWN_OUTCOME',
        `executor failure after possible write: ${redact(message)}; reconciliation required before retry`
      );
      this.setRunStatusIfRunning(runId, 'interrupted');
      return 'halt';
    }

    if (entry?.family === 'trust' && record.packageName !== undefined && result.outcome === 'succeeded') {
      this.store.recordTrustConfig({
        runId,
        packageName: record.packageName,
        appliedAt: new Date(this.clock.now()).toISOString()
      });
    }

    const summaryNote = result.summary === undefined ? undefined : redact(result.summary);
    switch (result.outcome) {
      case 'succeeded': {
        if (
          record.expectedDigest !== undefined &&
          result.digest !== undefined &&
          result.digest !== record.expectedDigest
        ) {
          this.store.transitionOperation(
            runId,
            record.operationId,
            'POSTCONDITION_MISMATCH',
            `confirmed digest mismatch: observed ${result.digest} differs from approved ${record.expectedDigest}`
          );
          this.quarantineRun(runId, record.operationId);
          return 'quarantined';
        }
        this.store.transitionOperation(
          runId,
          record.operationId,
          'VERIFYING',
          record.expectedDigest === undefined ? 'no approved digest to verify' : 'digest matches approved value'
        );
        this.store.transitionOperation(runId, record.operationId, 'SUCCEEDED', summaryNote);
        return 'continue';
      }
      case 'unknown':
        if (entry?.family === 'trust' && record.packageName !== undefined) {
          // Conservative spacing anchor: the trust write MAY have landed before the
          // outcome became unavailable; assume it did so future trust ops stay spaced.
          this.store.recordTrustConfig({
            runId,
            packageName: record.packageName,
            appliedAt: new Date(this.clock.now()).toISOString()
          });
        }
        this.store.transitionOperation(
          runId,
          record.operationId,
          'UNKNOWN_OUTCOME',
          'timeout or unavailable read-back after possible write; reconciliation required before retry'
        );
        this.setRunStatusIfRunning(runId, 'interrupted');
        return 'halt';
      case 'failed':
        this.store.transitionOperation(runId, record.operationId, 'FAILED', summaryNote ?? 'executor reported failure');
        return 'continue';
      case 'needsUserAction':
        this.store.transitionOperation(runId, record.operationId, 'NEEDS_USER_ACTION', summaryNote ?? 'user action required');
        this.setRunStatusIfRunning(runId, 'interrupted');
        return 'halt';
      case 'blockedByPolicy':
        this.store.transitionOperation(
          runId,
          record.operationId,
          'BLOCKED_BY_POLICY',
          summaryNote ?? 'local policy denied the action before any remote write'
        );
        return 'continue';
      default:
        throw new SchedulerUsageError(`executor returned an unknown outcome ${String((result as { outcome?: unknown }).outcome)}`);
    }
  }

  private quarantineRun(runId: string, mismatchedOperationId: string): void {
    this.setRunStatusIfRunning(runId, 'quarantined');
    for (const operation of this.store.getOperations(runId)) {
      if (operation.operationId === mismatchedOperationId) continue;
      if (operation.dependsOn.includes(mismatchedOperationId) && !isTerminalOpState(operation.state)) {
        this.store.transitionOperation(
          runId,
          operation.operationId,
          'BLOCKED_BY_POLICY',
          `quarantined: upstream ${mismatchedOperationId} POSTCONDITION_MISMATCH; no remote write attempted by this operation`
        );
      }
    }
  }

  private finalize(runId: string): void {
    const run = this.store.getRun(runId);
    if (run === undefined || run.status !== 'running') return;
    const states = this.store.getOperations(runId).map((operation) => operation.state);
    if (states.includes('POSTCONDITION_MISMATCH')) {
      this.store.setRunStatus(runId, 'quarantined');
      return;
    }
    if (states.includes('FAILED')) {
      this.store.setRunStatus(runId, 'failed');
      return;
    }
    if (
      states.includes('UNKNOWN_OUTCOME') ||
      states.includes('NEEDS_USER_ACTION') ||
      states.some((state) => !isTerminalOpState(state))
    ) {
      this.store.setRunStatus(runId, 'interrupted');
      return;
    }
    this.store.setRunStatus(runId, 'completed');
  }
}
