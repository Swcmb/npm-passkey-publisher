// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  SchedulerStore,
  SchedulerStoreUsageError,
  SecretStoreBoundaryError,
  type OperationRecord,
  type RunRecord
} from '../../src/scheduler-store.js';
import { IllegalOpTransitionError } from '../../src/scheduler-state.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';

function memoryStore(): SchedulerStore {
  return new SchedulerStore({ connection: new DatabaseSync(':memory:') });
}

function createRunWithOp(store: SchedulerStore, operationOverrides: Partial<Parameters<SchedulerStore['appendOperation']>[0]> = {}): void {
  store.createRun({
    runId: 'run-000000000001',
    batchId: 'batch-store-test',
    manifestHash: 'sha256:abc123',
    registryUrl: 'https://registry.npmjs.org',
    account: 'test-account'
  });
  store.appendOperation({
    runId: 'run-000000000001',
    operationId: 'op-1',
    catalogId: 'test-publish',
    packageName: 'demo-pkg',
    riskClass: 'destructive',
    dependsOn: [],
    isRepeatable: false,
    executable: true,
    ...operationOverrides
  });
}

test('createRun persists a stable queryable run row', () => {
  const store = memoryStore();
  store.createRun({
    runId: 'run-000000000001',
    batchId: 'batch-store-test',
    manifestHash: 'sha256:abc123',
    registryUrl: 'https://registry.npmjs.org',
    account: 'test-account'
  });
  const run: RunRecord | undefined = store.getRun('run-000000000001');
  assert.ok(run);
  assert.equal(run.batchId, 'batch-store-test');
  assert.equal(run.manifestHash, 'sha256:abc123');
  assert.equal(run.account, 'test-account');
  assert.equal(run.status, 'prepared', 'a prepared run has not started executing yet');
  assert.ok(run.createdAt);
  assert.ok(run.updatedAt);
});

test('environment snapshots store sanitized metadata keyed to the run', () => {
  const store = memoryStore();
  store.createRun({
    runId: 'run-000000000001',
    batchId: 'batch-store-test',
    manifestHash: 'sha256:abc123',
    registryUrl: 'https://registry.npmjs.org',
    account: 'test-account'
  });
  store.recordEnvironmentSnapshot({
    runId: 'run-000000000001',
    manifestHash: 'sha256:abc123',
    detail: JSON.stringify({ batchId: 'batch-store-test', operationCount: 2 })
  });
  const snapshots = store.getEnvironmentSnapshots('run-000000000001');
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0]?.['manifest_hash'], 'sha256:abc123');
  assert.ok(typeof snapshots[0]?.['captured_at'] === 'string');

  assert.throws(
    () =>
      store.recordEnvironmentSnapshot({
        runId: 'run-000000000001',
        manifestHash: 'sha256:abc123',
        detail: `env ${TEST_SENTINELS.aws}`
      }),
    SecretStoreBoundaryError
  );
  assert.equal(store.getEnvironmentSnapshots('run-000000000001').length, 1, 'rejected snapshot leaves no row');
});

test('appendOperation persists initial DISCOVERED state with package metadata only', () => {
  const store = memoryStore();
  createRunWithOp(store);
  const op: OperationRecord | undefined = store.getOperation('run-000000000001', 'op-1');
  assert.ok(op);
  assert.equal(op.state, 'DISCOVERED');
  assert.equal(op.catalogId, 'test-publish');
  assert.equal(op.packageName, 'demo-pkg');
  assert.equal(op.riskClass, 'destructive');
  assert.equal(op.isRepeatable, false);
  assert.equal(op.executable, true);
  assert.equal(op.attempts, 0);
});

test('transitionOperation validates legal transitions and persists EVERY change', () => {
  const store = memoryStore();
  createRunWithOp(store);
  const after1 = store.transitionOperation('run-000000000001', 'op-1', 'PREFLIGHT_OK');
  assert.equal(after1.state, 'PREFLIGHT_OK');
  const after2 = store.transitionOperation('run-000000000001', 'op-1', 'EXECUTING');
  assert.equal(after2.state, 'EXECUTING');
  assert.equal(after2.attempts, 1);
  const persisted = store.getOperation('run-000000000001', 'op-1');
  assert.equal(persisted?.state, 'EXECUTING');
  assert.ok(persisted?.updatedAt);
});

test('illegal transition is rejected as a usage error and nothing is persisted', () => {
  const store = memoryStore();
  createRunWithOp(store);
  store.transitionOperation('run-000000000001', 'op-1', 'PREFLIGHT_OK');
  assert.throws(
    () => store.transitionOperation('run-000000000001', 'op-1', 'SUCCEEDED'),
    (error: unknown) =>
      error instanceof IllegalOpTransitionError && error.exitCode === EXIT_CODES.usageError
  );
  assert.equal(store.getOperation('run-000000000001', 'op-1')?.state, 'PREFLIGHT_OK');
});

test('every state transition is recorded in the non-secret audit trail', () => {
  const store = memoryStore();
  createRunWithOp(store);
  store.transitionOperation('run-000000000001', 'op-1', 'PREFLIGHT_OK');
  store.transitionOperation('run-000000000001', 'op-1', 'EXECUTING');
  store.transitionOperation('run-000000000001', 'op-1', 'UNKNOWN_OUTCOME', 'timeout after possible write');
  const trail = store.getTransitions('run-000000000001', 'op-1');
  assert.deepEqual(
    trail.map((entry) => `${entry.from}->${entry.to}`),
    ['DISCOVERED->PREFLIGHT_OK', 'PREFLIGHT_OK->EXECUTING', 'EXECUTING->UNKNOWN_OUTCOME']
  );
  assert.equal(trail[2]?.note, 'timeout after possible write');
});

test('secret sentinel in any persisted column fails the write and leaves no trace', () => {
  const store = memoryStore();
  const secretAccount = `acc ${TEST_SENTINELS.github}`;
  assert.throws(
    () =>
      store.createRun({
        runId: 'run-000000000001',
        batchId: 'batch-store-test',
        manifestHash: 'sha256:abc123',
        registryUrl: 'https://registry.npmjs.org',
        account: secretAccount
      }),
    SecretStoreBoundaryError
  );
  assert.equal(store.getRun('run-000000000001'), undefined);

  createRunWithOp(store);
  assert.throws(
    () =>
      store.appendOperation({
        runId: 'run-000000000001',
        operationId: 'op-2',
        catalogId: 'test-publish',
        packageName: `demo-pkg ${TEST_SENTINELS.openai}`,
        riskClass: 'destructive',
        dependsOn: [],
        isRepeatable: false,
        executable: true
      }),
    SecretStoreBoundaryError
  );
  assert.equal(store.getOperation('run-000000000001', 'op-2'), undefined);
});

test('secret sentinel in a transition note fails and state stays untouched', () => {
  const store = memoryStore();
  createRunWithOp(store);
  store.transitionOperation('run-000000000001', 'op-1', 'PREFLIGHT_OK');
  assert.throws(
    () =>
      store.transitionOperation('run-000000000001', 'op-1', 'EXECUTING', `bearer ${TEST_SENTINELS.jwt}`),
    SecretStoreBoundaryError
  );
  assert.equal(store.getOperation('run-000000000001', 'op-1')?.state, 'PREFLIGHT_OK');
});

test('unknown run or operation id is a usage error', () => {
  const store = memoryStore();
  assert.throws(() => store.setRunStatus('run-missing', 'cancelled'), SchedulerStoreUsageError);
  createRunWithOp(store);
  assert.throws(
    () => store.transitionOperation('run-000000000001', 'op-missing', 'EXECUTING'),
    SchedulerStoreUsageError
  );
});

test('cancel is sticky: run status cannot leave cancelled', () => {
  const store = memoryStore();
  createRunWithOp(store);
  store.setRunStatus('run-000000000001', 'cancelled');
  assert.equal(store.getRun('run-000000000001')?.status, 'cancelled');
  assert.throws(
    () => store.setRunStatus('run-000000000001', 'running'),
    SchedulerStoreUsageError
  );
});

test('trust config records last applied time per package (non-secret)', () => {
  const store = memoryStore();
  store.recordTrustConfig({
    runId: 'run-000000000001',
    packageName: 'demo-pkg',
    repository: 'https://github.com/example/demo',
    appliedAt: '2026-01-01T00:00:00.000Z'
  });
  assert.equal(store.latestTrustAppliedAt('demo-pkg'), '2026-01-01T00:00:00.000Z');
  store.recordTrustConfig({
    runId: 'run-000000000002',
    packageName: 'demo-pkg',
    appliedAt: '2026-01-01T00:00:03.000Z'
  });
  assert.equal(store.latestTrustAppliedAt('demo-pkg'), '2026-01-01T00:00:03.000Z');
  assert.equal(store.latestTrustAppliedAt('other-pkg'), undefined);
});

test('state survives process restart: reopen the same DB file with a fresh store', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scheduler-store-test-'));
  try {
    const dbPath = join(dir, 'state.db');
    const first = new SchedulerStore({ connection: new DatabaseSync(dbPath) });
    createRunWithOp(first);
    first.transitionOperation('run-000000000001', 'op-1', 'PREFLIGHT_OK');
    first.transitionOperation('run-000000000001', 'op-1', 'EXECUTING');
    first.transitionOperation('run-000000000001', 'op-1', 'UNKNOWN_OUTCOME', 'killed during write');

    // Simulated restart: brand-new connection to the same file.
    const reopened = new SchedulerStore({ connection: new DatabaseSync(dbPath) });
    const run = reopened.getRun('run-000000000001');
    assert.ok(run);
    assert.equal(run.batchId, 'batch-store-test');
    const op = reopened.getOperation('run-000000000001', 'op-1');
    assert.equal(op?.state, 'UNKNOWN_OUTCOME');
    assert.equal(op?.attempts, 1);
    assert.equal(reopened.getTransitions('run-000000000001', 'op-1').length, 3);

    // The reopened store can continue transitions.
    const next = reopened.transitionOperation('run-000000000001', 'op-1', 'EXECUTING');
    assert.equal(next.state, 'EXECUTING');
    assert.equal(next.attempts, 2);
    first.connection.close();
    reopened.connection.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
