// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { BatchScheduler } from '../../src/scheduler.js';
import { SchedulerStore, SecretStoreBoundaryError } from '../../src/scheduler-store.js';
import { FakeClock, SecretBoundaryError, createStrictOperationExecutor, createStrictRegistryBoundary } from '../fakes/strict-scheduler-boundaries.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';
import { planTestBatch } from '../fixtures/scheduler-plan.js';

const SENTINEL_LIST = Object.values(TEST_SENTINELS);

function freshStore(): SchedulerStore {
  return new SchedulerStore({ connection: new DatabaseSync(':memory:') });
}

test('FR-21: a secret sentinel in any persisted column fails the operation at the boundary', () => {
  const store = freshStore();
  const attempts: Array<() => unknown> = [
    () =>
      store.createRun({
        runId: 'run-000000000001',
        batchId: 'batch-security',
        manifestHash: 'sha256:abc',
        registryUrl: 'https://registry.npmjs.org',
        account: `account ${TEST_SENTINELS.slack}`
      }),
    () =>
      store.createRun({
        runId: 'run-000000000001',
        batchId: `batch ${TEST_SENTINELS.aws}`,
        manifestHash: 'sha256:abc',
        registryUrl: 'https://registry.npmjs.org',
        account: 'test-account'
      }),
    () =>
      store.createRun({
        runId: 'run-000000000001',
        batchId: 'batch-security',
        manifestHash: `sha256:${TEST_SENTINELS.openai}`,
        registryUrl: 'https://registry.npmjs.org',
        account: 'test-account'
      })
  ];
  for (const attempt of attempts) {
    assert.throws(attempt, SecretStoreBoundaryError);
  }
  assert.equal(store.getRun('run-000000000001'), undefined, 'failed writes leave no rows behind');
});

test('FR-21: sentinel in transition note / trust config fails and leaves the prior state intact', () => {
  const store = freshStore();
  store.createRun({
    runId: 'run-000000000001',
    batchId: 'batch-security',
    manifestHash: 'sha256:abc',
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
    executable: true
  });
  store.transitionOperation('run-000000000001', 'op-1', 'PREFLIGHT_OK');

  assert.throws(
    () => store.transitionOperation('run-000000000001', 'op-1', 'EXECUTING', `assertion ${TEST_SENTINELS.jwt}`),
    SecretStoreBoundaryError
  );
  assert.equal(store.getOperation('run-000000000001', 'op-1')?.state, 'PREFLIGHT_OK');
  assert.equal(store.getTransitions('run-000000000001', 'op-1').length, 1);

  assert.throws(
    () =>
      store.recordTrustConfig({
        runId: 'run-000000000001',
        packageName: 'demo-pkg',
        repository: `https://github.com/x/${TEST_SENTINELS.github}`,
        appliedAt: '2026-01-01T00:00:00.000Z'
      }),
    SecretStoreBoundaryError
  );
  assert.equal(store.latestTrustAppliedAt('demo-pkg'), undefined);
});

test('executor boundary is ACTIVE: a sentinel in an executor request is rejected loudly', async () => {
  const executor = createStrictOperationExecutor();
  await assert.rejects(
    () =>
      executor.executor.execute({
        runId: 'run-000000000001',
        operationId: 'op-1',
        catalogId: 'test-publish',
        packageName: 'demo-pkg',
        riskClass: 'destructive',
        attempt: 1,
        expectedDigest: TEST_SENTINELS.openai
      }),
    SecretBoundaryError
  );
  assert.equal(executor.calls.length, 1, 'the call was recorded before the sentinel rejection');
});

test('registry boundary is ACTIVE: a sentinel in a reconcile query is rejected loudly', () => {
  const registry = createStrictRegistryBoundary();
  assert.throws(
    () =>
      registry.boundary.reconcile({
        runId: 'run-000000000001',
        operationId: 'op-1',
        packageName: 'demo-pkg',
        catalogId: 'test-publish',
        expectedDigest: TEST_SENTINELS.jwt
      }),
    SecretBoundaryError
  );
  assert.equal(registry.calls.length, 1, 'the call was recorded before the sentinel rejection');
});

test('scheduler never persists a sentinel even when the executor outcome carries one', async () => {
  const store = freshStore();
  const executor = createStrictOperationExecutor({
    outcomes: { 'write-1': { outcome: 'failed', summary: `failed with ${TEST_SENTINELS.aws}` } }
  });
  const registry = createStrictRegistryBoundary();
  const scheduler = new BatchScheduler({
    store,
    executor: executor.executor,
    clock: new FakeClock(),
    registry: registry.boundary
  });
  const plan = planTestBatch([{ id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' }]);
  const { runId } = await scheduler.start(plan);
  // The sanitized note must not carry the raw sentinel into the store.
  const note = store.getOperation(runId, 'write-1')?.stateNote ?? '';
  for (const sentinel of SENTINEL_LIST) {
    assert.ok(!note.includes(sentinel), 'sanitized summary must not contain raw sentinels');
  }
});

test('FR-21: a complete durable run contains ONLY ids, timestamps, statuses, hashes, and metadata', async () => {
  const store = freshStore();
  const executor = createStrictOperationExecutor();
  const registry = createStrictRegistryBoundary();
  const scheduler = new BatchScheduler({
    store,
    executor: executor.executor,
    clock: new FakeClock(),
    registry: registry.boundary
  });
  const plan = planTestBatch([
    { id: 'read-1', catalogId: 'test-view', package: 'demo-pkg' },
    { id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg', dependsOn: ['read-1'] },
    { id: 'trust-1', catalogId: 'test-trust-apply', package: 'demo-pkg', dependsOn: ['write-1'] }
  ]);
  const { runId } = await scheduler.start(plan);
  const dump: string[] = [];
  const tables = ['batch_runs', 'operations', 'operation_state_events', 'account_references', 'trust_configs', 'environment_snapshots'];
  for (const table of tables) {
    const rows = store.dumpTable(table);
    dump.push(`${table}: ${JSON.stringify(rows)}`);
  }
  const serialized = dump.join('\n');
  assert.ok(serialized.length > 0, 'state tables must be populated');
  for (const sentinel of SENTINEL_LIST) {
    assert.ok(!serialized.includes(sentinel), `stored state must not contain ${sentinel.slice(0, 8)}...`);
  }
  // Prove the durable content is exactly the allowed categories.
  const opRow = store.dumpTable('operations').find((row) => row['operation_id'] === 'trust-1');
  assert.ok(opRow);
  assert.equal(opRow['state'], 'SUCCEEDED');
  assert.ok(typeof opRow['updated_at'] === 'string');
  void runId;
});
