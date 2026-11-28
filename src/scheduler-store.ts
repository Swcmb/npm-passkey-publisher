// SPDX-License-Identifier: GPL-3.0-or-later
import { DatabaseSync } from 'node:sqlite';
import { EXIT_CODES } from './exit-codes.js';
import { containsSecret, redact } from './redact.js';
import {
  assertLegalOpTransition,
  isOpState,
  type OpState
} from './scheduler-state.js';

export type RunStatus =
  | 'prepared'
  | 'running'
  | 'awaiting-confirmation'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'quarantined'
  | 'interrupted';

export const RUN_STATUSES: readonly RunStatus[] = [
  'prepared',
  'running',
  'awaiting-confirmation',
  'completed',
  'failed',
  'cancelled',
  'quarantined',
  'interrupted'
] as const;

export class SecretStoreBoundaryError extends Error {
  public constructor(field: string) {
    super(`STORE SECRET BOUNDARY: field=${field} carried a secret sentinel; write refused`);
    this.name = 'SecretStoreBoundaryError';
  }
}

export class SchedulerStoreUsageError extends Error {
  public readonly exitCode: number;

  public constructor(message: string) {
    super(message);
    this.name = 'SchedulerStoreUsageError';
    this.exitCode = EXIT_CODES.usageError;
  }
}

export interface RunRecord {
  runId: string;
  batchId: string;
  manifestHash: string;
  registryUrl: string;
  account: string;
  status: RunStatus;
  createdAt: string;
  updatedAt: string;
}

export interface OperationRecord {
  runId: string;
  operationId: string;
  catalogId: string;
  packageName: string | undefined;
  riskClass: string;
  dependsOn: readonly string[];
  state: OpState;
  stateNote: string | undefined;
  expectedDigest: string | undefined;
  reconcileVerdict: string | undefined;
  isRepeatable: boolean;
  executable: boolean;
  attempts: number;
  createdAt: string;
  updatedAt: string;
}

export interface TransitionRecord {
  from: OpState;
  to: OpState;
  note: string | undefined;
  at: string;
}

export interface CreateRunRequest {
  runId: string;
  batchId: string;
  manifestHash: string;
  registryUrl: string;
  account: string;
}

export interface AppendOperationRequest {
  runId: string;
  operationId: string;
  catalogId: string;
  packageName?: string;
  riskClass: string;
  dependsOn: readonly string[];
  isRepeatable: boolean;
  executable: boolean;
}

export interface RecordTrustConfigRequest {
  runId: string;
  packageName: string;
  repository?: string;
  workflow?: string;
  appliedAt: string;
}

export interface SchedulerStoreOptions {
  connection: DatabaseSync;
}

const RUN_ID_PATTERN = /^run-[0-9a-zA-Z._-]{1,120}$/;

function assertNoSecret(value: unknown, field: string): void {
  if (typeof value === 'string' && containsSecret(value)) {
    throw new SecretStoreBoundaryError(field);
  }
}

export class SchedulerStore {
  public readonly connection: DatabaseSync;

  public constructor(options: SchedulerStoreOptions) {
    this.connection = options.connection;
    this.migrate();
  }

  private migrate(): void {
    this.connection.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS batch_runs (
        run_id TEXT PRIMARY KEY,
        batch_id TEXT NOT NULL,
        manifest_hash TEXT NOT NULL,
        registry_url TEXT NOT NULL,
        account TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS operations (
        run_id TEXT NOT NULL REFERENCES batch_runs(run_id),
        operation_id TEXT NOT NULL,
        catalog_id TEXT NOT NULL,
        package_name TEXT,
        risk_class TEXT NOT NULL,
        depends_on TEXT NOT NULL,
        state TEXT NOT NULL,
        state_note TEXT,
        expected_digest TEXT,
        reconcile_verdict TEXT,
        is_repeatable INTEGER NOT NULL DEFAULT 1,
        executable INTEGER NOT NULL DEFAULT 1,
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (run_id, operation_id)
      );
      CREATE TABLE IF NOT EXISTS operation_state_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        from_state TEXT NOT NULL,
        to_state TEXT NOT NULL,
        note TEXT,
        at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS account_references (
        account TEXT PRIMARY KEY,
        registry_url TEXT NOT NULL,
        first_seen_at TEXT NOT NULL,
        last_run_id TEXT
      );
      CREATE TABLE IF NOT EXISTS environment_snapshots (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL REFERENCES batch_runs(run_id),
        manifest_hash TEXT NOT NULL,
        detail TEXT,
        captured_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS trust_configs (
        package_name TEXT PRIMARY KEY,
        repository TEXT,
        workflow TEXT,
        last_applied_at TEXT,
        last_run_id TEXT
      );
    `);
  }

  private requireRunRow(runId: string): Record<string, unknown> {
    const row = this.connection
      .prepare('SELECT * FROM batch_runs WHERE run_id = ?')
      .get(runId) as Record<string, unknown> | undefined;
    if (row === undefined) {
      throw new SchedulerStoreUsageError(`STORE USAGE ERROR: unknown run ${runId}`);
    }
    return row;
  }

  private requireOperationRow(runId: string, operationId: string): Record<string, unknown> {
    const row = this.connection
      .prepare('SELECT * FROM operations WHERE run_id = ? AND operation_id = ?')
      .get(runId, operationId) as Record<string, unknown> | undefined;
    if (row === undefined) {
      throw new SchedulerStoreUsageError(`STORE USAGE ERROR: unknown operation ${operationId} in run ${runId}`);
    }
    return row;
  }

  private nowIso(): string {
    return new Date().toISOString();
  }

  public createRun(request: CreateRunRequest): RunRecord {
    assertNoSecret(request.runId, 'runId');
    assertNoSecret(request.batchId, 'batchId');
    assertNoSecret(request.manifestHash, 'manifestHash');
    assertNoSecret(request.registryUrl, 'registryUrl');
    assertNoSecret(request.account, 'account');
    if (!RUN_ID_PATTERN.test(request.runId)) {
      throw new SchedulerStoreUsageError(`STORE USAGE ERROR: runId ${request.runId} is not a valid run id`);
    }
    if (this.connection.prepare('SELECT 1 FROM batch_runs WHERE run_id = ?').get(request.runId)) {
      throw new SchedulerStoreUsageError(`STORE USAGE ERROR: run ${request.runId} already exists`);
    }
    const now = this.nowIso();
    this.connection
      .prepare(
        `INSERT INTO batch_runs (run_id, batch_id, manifest_hash, registry_url, account, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'prepared', ?, ?)`
      )
      .run(
        request.runId,
        request.batchId,
        request.manifestHash,
        request.registryUrl,
        request.account,
        now,
        now
      );
    this.connection
      .prepare(
        `INSERT INTO account_references (account, registry_url, first_seen_at, last_run_id)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(account) DO UPDATE SET last_run_id = excluded.last_run_id, registry_url = excluded.registry_url`
      )
      .run(request.account, request.registryUrl, now, request.runId);
    return this.getRun(request.runId) as RunRecord;
  }

  public getRun(runId: string): RunRecord | undefined {
    assertNoSecret(runId, 'runId');
    const row = this.connection
      .prepare('SELECT * FROM batch_runs WHERE run_id = ?')
      .get(runId) as Record<string, unknown> | undefined;
    if (row === undefined) return undefined;
    return {
      runId: row['run_id'] as string,
      batchId: row['batch_id'] as string,
      manifestHash: row['manifest_hash'] as string,
      registryUrl: row['registry_url'] as string,
      account: row['account'] as string,
      status: row['status'] as RunStatus,
      createdAt: row['created_at'] as string,
      updatedAt: row['updated_at'] as string
    };
  }

  public listRunIds(): string[] {
    const rows = this.connection
      .prepare('SELECT run_id FROM batch_runs ORDER BY created_at, run_id')
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => row['run_id'] as string);
  }

  /** Read-only account references for the C-9 no-argument status overview. */
  public listAccountReferences(): Array<{
    account: string;
    registryUrl: string;
    lastRunId?: string;
    firstSeenAt?: string;
  }> {
    const rows = this.connection
      .prepare('SELECT account, registry_url, last_run_id, first_seen_at FROM account_references ORDER BY first_seen_at, account')
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      account: row['account'] as string,
      registryUrl: row['registry_url'] as string,
      ...(row['last_run_id'] === null ? {} : { lastRunId: row['last_run_id'] as string }),
      firstSeenAt: row['first_seen_at'] as string
    }));
  }

  /** Read-only Trust records for the C-9 no-argument status overview. */
  public listTrustConfigs(): Array<{
    packageName: string;
    repository?: string;
    workflow?: string;
    lastAppliedAt?: string;
    lastRunId?: string;
  }> {
    const rows = this.connection
      .prepare('SELECT package_name, repository, workflow, last_applied_at, last_run_id FROM trust_configs ORDER BY package_name')
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      packageName: row['package_name'] as string,
      ...(row['repository'] === null ? {} : { repository: row['repository'] as string }),
      ...(row['workflow'] === null ? {} : { workflow: row['workflow'] as string }),
      ...(row['last_applied_at'] === null ? {} : { lastAppliedAt: row['last_applied_at'] as string }),
      ...(row['last_run_id'] === null ? {} : { lastRunId: row['last_run_id'] as string })
    }));
  }

  public setRunStatus(runId: string, status: RunStatus): void {
    assertNoSecret(runId, 'runId');
    if (!(RUN_STATUSES as readonly string[]).includes(status)) {
      throw new SchedulerStoreUsageError(`STORE USAGE ERROR: unknown run status ${String(status)}`);
    }
    const current = this.getRun(runId);
    if (current === undefined) {
      throw new SchedulerStoreUsageError(`STORE USAGE ERROR: unknown run ${runId}`);
    }
    if (current.status === 'cancelled') {
      throw new SchedulerStoreUsageError(`STORE USAGE ERROR: run ${runId} is cancelled; its status is sticky`);
    }
    this.connection
      .prepare('UPDATE batch_runs SET status = ?, updated_at = ? WHERE run_id = ?')
      .run(status, this.nowIso(), runId);
  }

  public appendOperation(request: AppendOperationRequest): OperationRecord {
    assertNoSecret(request.runId, 'runId');
    assertNoSecret(request.operationId, 'operationId');
    assertNoSecret(request.catalogId, 'catalogId');
    assertNoSecret(request.packageName ?? '', 'packageName');
    assertNoSecret(request.riskClass, 'riskClass');
    for (const dependency of request.dependsOn) assertNoSecret(dependency, 'dependsOn');
    this.requireRunRow(request.runId);
    const now = this.nowIso();
    this.connection
      .prepare(
        `INSERT INTO operations (
           run_id, operation_id, catalog_id, package_name, risk_class, depends_on,
           state, state_note, expected_digest, is_repeatable, executable, attempts, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'DISCOVERED', NULL, NULL, ?, ?, 0, ?, ?)`
      )
      .run(
        request.runId,
        request.operationId,
        request.catalogId,
        request.packageName ?? null,
        request.riskClass,
        JSON.stringify([...request.dependsOn]),
        request.isRepeatable ? 1 : 0,
        request.executable ? 1 : 0,
        now,
        now
      );
    return this.getOperation(request.runId, request.operationId) as OperationRecord;
  }

  private rowToOperation(row: Record<string, unknown>): OperationRecord {
    return {
      runId: row['run_id'] as string,
      operationId: row['operation_id'] as string,
      catalogId: row['catalog_id'] as string,
      packageName: (row['package_name'] as string | null) ?? undefined,
      riskClass: row['risk_class'] as string,
      dependsOn: JSON.parse(row['depends_on'] as string) as string[],
      state: row['state'] as OpState,
      stateNote: (row['state_note'] as string | null) ?? undefined,
      expectedDigest: (row['expected_digest'] as string | null) ?? undefined,
      reconcileVerdict: (row['reconcile_verdict'] as string | null) ?? undefined,
      isRepeatable: row['is_repeatable'] === 1,
      executable: row['executable'] === 1,
      attempts: row['attempts'] as number,
      createdAt: row['created_at'] as string,
      updatedAt: row['updated_at'] as string
    };
  }

  public getOperation(runId: string, operationId: string): OperationRecord | undefined {
    assertNoSecret(runId, 'runId');
    assertNoSecret(operationId, 'operationId');
    const row = this.connection
      .prepare('SELECT * FROM operations WHERE run_id = ? AND operation_id = ?')
      .get(runId, operationId) as Record<string, unknown> | undefined;
    return row === undefined ? undefined : this.rowToOperation(row);
  }

  public getOperations(runId: string): OperationRecord[] {
    assertNoSecret(runId, 'runId');
    const rows = this.connection
      .prepare('SELECT * FROM operations WHERE run_id = ? ORDER BY created_at, operation_id')
      .all(runId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.rowToOperation(row));
  }

  public setOperationExpectedDigest(runId: string, operationId: string, digest: string): void {
    assertNoSecret(digest, 'expectedDigest');
    this.requireOperationRow(runId, operationId);
    this.connection
      .prepare('UPDATE operations SET expected_digest = ?, updated_at = ? WHERE run_id = ? AND operation_id = ?')
      .run(digest, this.nowIso(), runId, operationId);
  }

  public setOperationReconcileVerdict(runId: string, operationId: string, verdict: string): void {
    assertNoSecret(verdict, 'reconcileVerdict');
    if (!['not-applied', 'applied-verified', 'applied-digest-mismatch', 'unavailable'].includes(verdict)) {
      throw new SchedulerStoreUsageError(`STORE USAGE ERROR: unknown reconcile verdict ${verdict}`);
    }
    this.requireOperationRow(runId, operationId);
    this.connection
      .prepare('UPDATE operations SET reconcile_verdict = ?, updated_at = ? WHERE run_id = ? AND operation_id = ?')
      .run(verdict, this.nowIso(), runId, operationId);
  }

  public transitionOperation(runId: string, operationId: string, to: OpState, note?: string): OperationRecord {
    assertNoSecret(note ?? '', 'note');
    if (!isOpState(to)) {
      throw new SchedulerStoreUsageError(`STORE USAGE ERROR: unknown op state ${String(to)}`);
    }
    const row = this.requireOperationRow(runId, operationId);
    const from = row['state'] as OpState;
    assertLegalOpTransition(from, to);
    const sanitizedNote = note === undefined ? null : redact(note);
    const now = this.nowIso();
    const nextAttempts = to === 'EXECUTING' ? ((row['attempts'] as number) + 1) : (row['attempts'] as number);
    this.connection
      .prepare(
        `UPDATE operations SET state = ?, state_note = ?, attempts = ?, updated_at = ?
         WHERE run_id = ? AND operation_id = ?`
      )
      .run(to, sanitizedNote, nextAttempts, now, runId, operationId);
    this.connection
      .prepare(
        `INSERT INTO operation_state_events (run_id, operation_id, from_state, to_state, note, at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(runId, operationId, from, to, sanitizedNote, now);
    return this.getOperation(runId, operationId) as OperationRecord;
  }

  public getTransitions(runId: string, operationId: string): TransitionRecord[] {
    assertNoSecret(runId, 'runId');
    assertNoSecret(operationId, 'operationId');
    const rows = this.connection
      .prepare(
        `SELECT from_state, to_state, note, at FROM operation_state_events
         WHERE run_id = ? AND operation_id = ? ORDER BY seq`
      )
      .all(runId, operationId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      from: row['from_state'] as OpState,
      to: row['to_state'] as OpState,
      note: (row['note'] as string | null) ?? undefined,
      at: row['at'] as string
    }));
  }

  public recordEnvironmentSnapshot(request: { runId: string; manifestHash: string; detail?: string }): void {
    assertNoSecret(request.runId, 'runId');
    assertNoSecret(request.manifestHash, 'manifestHash');
    assertNoSecret(request.detail ?? '', 'detail');
    this.requireRunRow(request.runId);
    this.connection
      .prepare('INSERT INTO environment_snapshots (run_id, manifest_hash, detail, captured_at) VALUES (?, ?, ?, ?)')
      .run(request.runId, request.manifestHash, request.detail ?? null, this.nowIso());
  }

  public getEnvironmentSnapshots(runId: string): Array<Record<string, unknown>> {
    assertNoSecret(runId, 'runId');
    return this.connection
      .prepare('SELECT * FROM environment_snapshots WHERE run_id = ? ORDER BY seq')
      .all(runId) as Array<Record<string, unknown>>;
  }

  public recordTrustConfig(request: RecordTrustConfigRequest): void {
    assertNoSecret(request.runId, 'runId');
    assertNoSecret(request.packageName, 'packageName');
    assertNoSecret(request.repository ?? '', 'repository');
    assertNoSecret(request.workflow ?? '', 'workflow');
    this.connection
      .prepare(
        `INSERT INTO trust_configs (package_name, repository, workflow, last_applied_at, last_run_id)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(package_name) DO UPDATE SET
           repository = excluded.repository,
           workflow = excluded.workflow,
           last_applied_at = excluded.last_applied_at,
           last_run_id = excluded.last_run_id`
      )
      .run(
        request.packageName,
        request.repository ?? null,
        request.workflow ?? null,
        request.appliedAt,
        request.runId
      );
  }

  public latestTrustAppliedAt(packageName: string): string | undefined {
    assertNoSecret(packageName, 'packageName');
    const row = this.connection
      .prepare('SELECT last_applied_at FROM trust_configs WHERE package_name = ?')
      .get(packageName) as Record<string, unknown> | undefined;
    return row === undefined ? undefined : ((row['last_applied_at'] as string | null) ?? undefined);
  }

  public dumpTable(table: string): Array<Record<string, unknown>> {
    const allowed = ['batch_runs', 'operations', 'operation_state_events', 'account_references', 'trust_configs', 'environment_snapshots'];
    if (!allowed.includes(table)) {
      throw new SchedulerStoreUsageError(`STORE USAGE ERROR: table ${table} is not dumpable`);
    }
    const rows = this.connection.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>;
    return rows;
  }
}
