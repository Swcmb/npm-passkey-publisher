// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { BatchScheduler, type ExecuteResult, type RunStatusReport } from '../../src/scheduler.js';
import { SchedulerStore } from '../../src/scheduler-store.js';
import { FakeClock, createStrictOperationExecutor, createStrictRegistryBoundary } from '../fakes/strict-scheduler-boundaries.js';
import { planTestBatch, TEST_SCHEDULER_CATALOG } from '../fixtures/scheduler-plan.js';

let dir: string;
let dbPath: string;

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'scheduler-restart-integration-'));
  dbPath = join(dir, 'state.db');
});

after(() => {
  for (const connection of openConnections) {
    try {
      connection.close();
    } catch {
      // already closed
    }
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const openConnections: DatabaseSync[] = [];

function openStore(): SchedulerStore {
  const connection = new DatabaseSync(dbPath);
  openConnections.push(connection);
  return new SchedulerStore({ connection });
}

function makeScheduler(
  store: SchedulerStore,
  options: {
    outcomes?: Readonly<Record<string, ExecuteResult>>;
    registry?: Parameters<typeof createStrictRegistryBoundary>[0];
  } = {}
): { scheduler: BatchScheduler; executor: ReturnType<typeof createStrictOperationExecutor>; registry: ReturnType<typeof createStrictRegistryBoundary> } {
  const executor = createStrictOperationExecutor({ outcomes: options.outcomes });
  const registry = createStrictRegistryBoundary(options.registry ?? {});
  const scheduler = new BatchScheduler({
    store,
    executor: executor.executor,
    clock: new FakeClock(),
    registry: registry.boundary,
    catalog: TEST_SCHEDULER_CATALOG
  });
  return { scheduler, executor, registry };
}

function statesOf(status: RunStatusReport): Record<string, string> {
  return Object.fromEntries(status.operations.map((op) => [op.operationId, op.state]));
}

test('interruption BEFORE the write: op never started, run-ID continuity holds, resume shows non-repeatable op then runs it once', async () => {
  const plan = planTestBatch([
    { id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' },
    { id: 'write-2', catalogId: 'test-publish', package: 'demo-pkg', dependsOn: ['write-1'] }
  ]);
  const prepared = makeScheduler(openStore());
  const { runId } = await prepared.scheduler.prepare(plan);

  // Simulated restart: process died before driving the queue.
  const restarted = makeScheduler(openStore());
  const status = restarted.scheduler.status(runId);
  assert.ok(status, 'status(runId) must work after restart on the reopened DB');
  assert.equal(status.batchId, 'batch-scheduler-test');
  assert.equal(status.manifestHash, plan.manifestHash);
  assert.deepEqual(statesOf(status), { 'write-1': 'DISCOVERED', 'write-2': 'DISCOVERED' });
  assert.equal(restarted.executor.calls.length, 0, 'the interrupted op never started');

  const gated = await restarted.scheduler.resume(runId);
  assert.equal(gated.continued, false);
  assert.equal(gated.requiresConfirmation, true);
  assert.deepEqual(gated.reconciliation, []);
  assert.deepEqual(
    gated.nonRepeatableOperations.map((op) => op.operationId),
    ['write-1', 'write-2'],
    'destructive ops are non-repeatable and shown before continuing'
  );
  assert.equal(restarted.executor.calls.length, 0);

  const resumed = await restarted.scheduler.resume(runId, { confirmResume: true });
  assert.equal(resumed.continued, true);
  assert.deepEqual(
    restarted.executor.calls.map((call) => call.request.operationId),
    ['write-1', 'write-2'],
    'each op executed exactly once, zero blind duplicates'
  );
  const finalStatus = restarted.scheduler.status(runId);
  assert.equal(finalStatus?.status, 'completed');
  assert.equal(statesOf(finalStatus)['write-1'], 'SUCCEEDED');
});

test('interruption DURING the write: persisted EXECUTING becomes UNKNOWN_OUTCOME pending reconciliation; retry only after reconcile confirms not-applied', async () => {
  const plan = planTestBatch([{ id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' }]);
  const crashStore = openStore();
  const crashed = makeScheduler(crashStore);
  const { runId } = await crashed.scheduler.prepare(plan);
  // Simulate a killed process that had persisted EXECUTING (possible write in flight).
  crashStore.transitionOperation(runId, 'write-1', 'PREFLIGHT_OK');
  crashStore.transitionOperation(runId, 'write-1', 'EXECUTING');

  // Restart.
  const registryNotApplied = makeScheduler(openStore(), {
    registry: { verdicts: { 'write-1': { applied: false } } }
  });
  const gated = await registryNotApplied.scheduler.resume(runId);
  assert.equal(gated.continued, false);
  assert.deepEqual(gated.reconciliation, [
    { operationId: 'write-1', reconciled: true, verdict: 'not-applied', resultState: 'UNKNOWN_OUTCOME' }
  ]);
  assert.equal(registryNotApplied.executor.calls.length, 0, 'no blind retry before user confirmation');

  const resumed = await registryNotApplied.scheduler.resume(runId, { confirmResume: true });
  assert.equal(resumed.continued, true);
  assert.deepEqual(
    registryNotApplied.executor.calls.map((call) => call.request.operationId),
    ['write-1'],
    'exactly one reconciled re-execution, zero blind duplicates'
  );
  const trail = openStore().getTransitions(runId, 'write-1').map((t) => `${t.from}->${t.to}`);
  assert.ok(trail.includes('EXECUTING->UNKNOWN_OUTCOME'), 'restart must normalize EXECUTING to UNKNOWN_OUTCOME');
  assert.ok(trail.includes('UNKNOWN_OUTCOME->EXECUTING'), 'reconciled not-applied re-enters EXECUTING');
  assert.equal(openStore().getOperation(runId, 'write-1')?.state, 'SUCCEEDED');
});

test('interruption with unknown executor outcome mid-run stays UNKNOWN_OUTCOME; reconcile unavailable never retries', async () => {
  const plan = planTestBatch([{ id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' }]);
  const crashed = makeScheduler(openStore(), { outcomes: { 'write-1': { outcome: 'unknown' } } });
  const { runId } = await crashed.scheduler.start(plan);
  assert.equal(crashed.scheduler.status(runId)?.status, 'interrupted');
  assert.equal(crashed.executor.calls.length, 1);

  // Restart while the Registry read-back is unavailable.
  const restarted = makeScheduler(openStore(), { registry: { unavailable: ['write-1'] } });
  const report = await restarted.scheduler.resume(runId);
  assert.equal(report.continued, false);
  assert.equal(report.requiresConfirmation, true);
  assert.deepEqual(report.reconciliation, [
    { operationId: 'write-1', reconciled: false, verdict: 'registry-unavailable', resultState: 'UNKNOWN_OUTCOME' }
  ]);
  assert.equal(restarted.executor.calls.length, 0, 'unknown read-back forbids any retry');
  const afterConfirm = await restarted.scheduler.resume(runId, { confirmResume: true });
  assert.equal(afterConfirm.continued, true);
  assert.equal(restarted.executor.calls.length, 0, 'still no retry: UNKNOWN_OUTCOME without reconciliation is untouchable');
  assert.equal(openStore().getOperation(runId, 'write-1')?.state, 'UNKNOWN_OUTCOME');
});

test('interruption AFTER the write (VERIFYING persisted): restart reconciles applied-verified to SUCCEEDED without republishing', async () => {
  const plan = planTestBatch([
    { id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' },
    { id: 'write-2', catalogId: 'test-publish', package: 'demo-pkg', dependsOn: ['write-1'] }
  ]);
  const crashStore = openStore();
  const crashed = makeScheduler(crashStore);
  const { runId } = await crashed.scheduler.prepare(plan);
  // Simulate: write happened, process died while VERIFYING.
  crashStore.transitionOperation(runId, 'write-1', 'PREFLIGHT_OK');
  crashStore.transitionOperation(runId, 'write-1', 'EXECUTING');
  crashStore.transitionOperation(runId, 'write-1', 'VERIFYING');

  const registryApplied = makeScheduler(openStore(), {
    registry: { verdicts: { 'write-1': { applied: true, digestMatch: true, observedDigest: 'sha256:ok' } } }
  });
  const report = await registryApplied.scheduler.resume(runId, { confirmResume: true });
  assert.equal(report.continued, true);
  assert.deepEqual(report.reconciliation, [
    { operationId: 'write-1', reconciled: true, verdict: 'applied-verified', resultState: 'SUCCEEDED' }
  ]);
  assert.deepEqual(
    registryApplied.executor.calls.map((call) => call.request.operationId),
    ['write-2'],
    'write-1 is NOT re-executed (no republish); only the independent dependent runs'
  );
  const finalStatus = registryApplied.scheduler.status(runId);
  assert.equal(finalStatus?.status, 'completed');
  assert.equal(statesOf(finalStatus)['write-1'], 'SUCCEEDED');
  assert.equal(statesOf(finalStatus)['write-2'], 'SUCCEEDED');
});

test('confirmed digest mismatch quarantines the batch, blocks dependent writes, and resume stays halted', async () => {
  const plan = planTestBatch([
    { id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' },
    { id: 'write-2', catalogId: 'test-publish', package: 'demo-pkg', dependsOn: ['write-1'] }
  ]);
  const crashed = makeScheduler(openStore(), {
    outcomes: { 'write-1': { outcome: 'unknown' } }
  });
  const { runId } = await crashed.scheduler.start(plan);

  const registryMismatch = makeScheduler(openStore(), {
    registry: { verdicts: { 'write-1': { applied: true, digestMatch: false, observedDigest: 'sha256:attacker' } } }
  });
  const report = await registryMismatch.scheduler.resume(runId, { confirmResume: true });
  assert.deepEqual(report.reconciliation, [
    { operationId: 'write-1', reconciled: true, verdict: 'applied-digest-mismatch', resultState: 'POSTCONDITION_MISMATCH' }
  ]);
  const status = registryMismatch.scheduler.status(runId);
  assert.equal(status?.status, 'quarantined');
  assert.equal(statesOf(status)['write-1'], 'POSTCONDITION_MISMATCH');
  assert.equal(statesOf(status)['write-2'], 'BLOCKED_BY_POLICY');
  assert.equal(registryMismatch.executor.calls.length, 0, 'no automatic retry/rollback/republish');
  const attempted = await registryMismatch.scheduler.resume(runId, { confirmResume: true });
  assert.equal(attempted.continued, false, 'quarantine requires explicit user-directed remediation');
  assert.equal(registryMismatch.executor.calls.length, 0);
});

test('cancel after interruption skips every queued write and keeps the ambiguous outcome', async () => {
  const plan = planTestBatch([
    { id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' },
    { id: 'write-2', catalogId: 'test-publish', package: 'demo-pkg', dependsOn: ['write-1'] }
  ]);
  const crashed = makeScheduler(openStore(), { outcomes: { 'write-1': { outcome: 'unknown' } } });
  const { runId } = await crashed.scheduler.start(plan);

  const restarted = makeScheduler(openStore());
  const cancelReport = await restarted.scheduler.cancel(runId);
  assert.deepEqual(cancelReport.skippedOperations, ['write-2']);
  assert.deepEqual(cancelReport.untouchedOperations, [{ operationId: 'write-1', state: 'UNKNOWN_OUTCOME' }]);
  assert.equal(restarted.scheduler.status(runId)?.status, 'cancelled');
  assert.equal(restarted.executor.calls.length, 0);
  await assert.rejects(() => restarted.scheduler.resume(runId), /cancelled/);
});

test('a full supported-catalog batch plans, runs, and completes with a stable queryable run id across restarts', async () => {
  const plan = planTestBatch([
    { id: 'read-1', catalogId: 'test-view', package: 'demo-pkg' },
    { id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg', dependsOn: ['read-1'] },
    { id: 'trust-1', catalogId: 'test-trust-apply', package: 'demo-pkg', dependsOn: ['write-1'] }
  ]);
  const first = makeScheduler(openStore());
  const { runId } = await first.scheduler.start(plan);
  assert.equal(first.scheduler.status(runId)?.status, 'completed');

  const restarted = makeScheduler(openStore());
  const status = restarted.scheduler.status(runId);
  assert.ok(status);
  assert.equal(status.runId, runId);
  assert.equal(status.status, 'completed');
  assert.deepEqual(statesOf(status), { 'read-1': 'SUCCEEDED', 'write-1': 'SUCCEEDED', 'trust-1': 'SUCCEEDED' });
});
