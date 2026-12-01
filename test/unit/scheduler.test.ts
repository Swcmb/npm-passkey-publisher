// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  BatchScheduler,
  SchedulerUsageError,
  type ExecuteResult,
  type RunStatusReport
} from '../../src/scheduler.js';
import { SchedulerStore } from '../../src/scheduler-store.js';
import {
  FakeClock,
  createStrictOperationExecutor,
  createStrictRegistryBoundary,
  type StrictOperationExecutor,
  type StrictRegistryBoundary
} from '../fakes/strict-scheduler-boundaries.js';
import {
  TEST_SCHEDULER_CATALOG,
  makeCatalogEntry,
  planTestBatch
} from '../fixtures/scheduler-plan.js';
import type { OperationExecutor } from '../../src/scheduler.js';

interface Harness {
  scheduler: BatchScheduler;
  store: SchedulerStore;
  executor: StrictOperationExecutor;
  registry: StrictRegistryBoundary;
  clock: FakeClock;
}

interface HarnessOptions {
  outcomes?: Readonly<Record<string, ExecuteResult>>;
  crashOn?: Readonly<Record<string, Error>>;
  respond?: (request: Parameters<OperationExecutor['execute']>[0]) => Promise<ExecuteResult> | ExecuteResult;
  registry?: Parameters<typeof createStrictRegistryBoundary>[0];
  clock?: FakeClock;
  readOnlyConcurrency?: number;
  trustSpacingMs?: number;
}

function makeHarness(options: HarnessOptions = {}): Harness {
  const store = new SchedulerStore({ connection: new DatabaseSync(':memory:') });
  const executor = createStrictOperationExecutor({
    outcomes: options.outcomes,
    crashOn: options.crashOn,
    respond: options.respond
  });
  const registry = createStrictRegistryBoundary(options.registry ?? {});
  const clock = options.clock ?? new FakeClock();
  const scheduler = new BatchScheduler({
    store,
    executor: executor.executor,
    clock,
    registry: registry.boundary,
    catalog: TEST_SCHEDULER_CATALOG,
    ...(options.readOnlyConcurrency === undefined ? {} : { readOnlyConcurrency: options.readOnlyConcurrency }),
    ...(options.trustSpacingMs === undefined ? {} : { trustSpacingMs: options.trustSpacingMs })
  });
  return { scheduler, store, executor, registry, clock };
}

function onlyRunId(store: SchedulerStore): string {
  const ids = store.listRunIds();
  assert.equal(ids.length, 1);
  return ids[0] as string;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

function statesOf(status: RunStatusReport): Record<string, string> {
  return Object.fromEntries(status.operations.map((op) => [op.operationId, op.state]));
}

test('executes operations in dependency order and persists every lifecycle state', async () => {
  const { scheduler, executor, store } = makeHarness();
  const plan = planTestBatch([
    { id: 'read-1', catalogId: 'test-view', package: 'demo-pkg' },
    { id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg', dependsOn: ['read-1'] }
  ]);
  const { runId } = await scheduler.start(plan);
  assert.match(runId, /^run-[0-9a-f]{16}$/);

  assert.deepEqual(
    executor.calls.map((call) => call.request.operationId),
    ['read-1', 'write-1']
  );
  const status = scheduler.status(runId);
  assert.ok(status);
  assert.equal(status.status, 'completed');
  assert.equal(status.batchId, 'batch-scheduler-test');
  assert.equal(status.manifestHash, plan.manifestHash);
  assert.equal(status.account, 'test-account');
  const states = statesOf(status);
  assert.equal(states['read-1'], 'SUCCEEDED');
  assert.equal(states['write-1'], 'SUCCEEDED');
  const trail = store.getTransitions(runId, 'write-1').map((t) => t.to);
  assert.deepEqual(trail, ['PREFLIGHT_OK', 'EXECUTING', 'VERIFYING', 'SUCCEEDED']);
  assert.equal(store.getOperation(runId, 'write-1')?.attempts, 1);
});

test('authenticated writes are strictly serial per account: no second write starts while one is in flight', async () => {
  let releaseWrite: ((result: ExecuteResult) => void) | undefined;
  const writeGate = new Promise<ExecuteResult>((resolve) => {
    releaseWrite = resolve;
  });
  const { scheduler, executor, store } = makeHarness({
    respond: (request) => (request.operationId === 'write-1' ? writeGate : { outcome: 'succeeded' })
  });
  const plan = planTestBatch([
    { id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' },
    { id: 'write-2', catalogId: 'test-publish', package: 'demo-pkg', dependsOn: ['write-1'] }
  ]);
  const pending = scheduler.start(plan);
  await settle();
  const runId = onlyRunId(store);
  // write-1 is held inside the executor; write-2 must still be untouched.
  assert.equal(executor.calls.length, 1);
  assert.equal(store.getOperation(runId, 'write-2')?.state, 'DISCOVERED');
  releaseWrite?.({ outcome: 'succeeded' });
  await pending;
  assert.equal(executor.calls.length, 2);
  assert.equal(scheduler.status(runId)?.status, 'completed');
});

test('each WebAuthn ceremony chain runs once and ceremonies never overlap on one account', async () => {
  const { scheduler, executor, store } = makeHarness();
  const plan = planTestBatch([
    { id: 'trust-1', catalogId: 'test-trust-apply', package: 'demo-pkg' },
    { id: 'trust-2', catalogId: 'test-trust-apply', package: 'demo-pkg', dependsOn: ['trust-1'] }
  ]);
  await scheduler.start(plan);
  const runId = onlyRunId(store);
  const t1Chain = store.getTransitions(runId, 'trust-1').map((t) => t.to);
  assert.ok(t1Chain.includes('AUTH_PENDING'), 'trust-1 must pass through AUTH_PENDING');
  assert.ok(t1Chain.includes('AUTHENTICATED'), 'trust-1 must pass through AUTHENTICATED');
  const t2Chain = store.getTransitions(runId, 'trust-2').map((t) => t.to);
  assert.ok(t2Chain.includes('AUTH_PENDING'), 'trust-2 must pass through AUTH_PENDING');
  const t1AuthIndex = t1Chain.indexOf('AUTHENTICATED');
  assert.ok(t1AuthIndex >= 0 && t1AuthIndex < t1Chain.indexOf('EXECUTING'));
  // Serial engine: trust-2's ceremony can only start after trust-1 finished.
  assert.deepEqual(executor.calls.map((call) => call.request.operationId), ['trust-1', 'trust-2']);
});

test('trust ops on the same package are spaced >= 2s via the injected clock (no real sleeps)', async () => {
  const { scheduler, executor, clock } = makeHarness();
  const plan = planTestBatch([
    { id: 'trust-1', catalogId: 'test-trust-apply', package: 'demo-pkg' },
    { id: 'trust-2', catalogId: 'test-trust-apply', package: 'demo-pkg', dependsOn: ['trust-1'] }
  ]);
  await scheduler.start(plan);
  assert.deepEqual(clock.sleeps, [2000]);
  assert.deepEqual(executor.calls.map((call) => call.request.operationId), ['trust-1', 'trust-2']);
});

test('trust ops on different packages do not wait', async () => {
  const { scheduler, clock } = makeHarness();
  const plan = planTestBatch([
    { id: 'trust-a', catalogId: 'test-trust-apply', package: 'demo-pkg' },
    { id: 'trust-b', catalogId: 'test-trust-apply', package: 'other-pkg', dependsOn: ['trust-a'] }
  ]);
  await scheduler.start(plan);
  assert.deepEqual(clock.sleeps, []);
});

test('trust spacing survives a restart because the last-applied time is persisted in SQLite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scheduler-trust-restart-'));
  let firstStore: SchedulerStore | undefined;
  let restartedStore: SchedulerStore | undefined;
  try {
    const dbPath = join(dir, 'state.db');
    firstStore = new SchedulerStore({ connection: new DatabaseSync(dbPath) });
    const firstClock = new FakeClock();
    const firstExecutor = createStrictOperationExecutor();
    const firstRegistry = createStrictRegistryBoundary();
    const first = new BatchScheduler({
      store: firstStore,
      executor: firstExecutor.executor,
      clock: firstClock,
      registry: firstRegistry.boundary,
      catalog: TEST_SCHEDULER_CATALOG
    });
    const firstPlan = planTestBatch([{ id: 'trust-1', catalogId: 'test-trust-apply', package: 'demo-pkg' }]);
    const { runId } = await first.start(firstPlan);
    assert.deepEqual(firstClock.sleeps, []);

    // Simulated restart: fresh store over the same file, fresh clock.
    const restartedClock = new FakeClock();
    const restartedExecutor = createStrictOperationExecutor();
    const restartedRegistry = createStrictRegistryBoundary();
    restartedStore = new SchedulerStore({ connection: new DatabaseSync(dbPath) });
    const restarted = new BatchScheduler({
      store: restartedStore,
      executor: restartedExecutor.executor,
      clock: restartedClock,
      registry: restartedRegistry.boundary,
      catalog: TEST_SCHEDULER_CATALOG
    });
    const secondPlan = planTestBatch(
      [{ id: 'trust-2', catalogId: 'test-trust-apply', package: 'demo-pkg' }],
      { overrides: { batchId: 'batch-scheduler-test-2' } }
    );
    await restarted.start(secondPlan);
    assert.deepEqual(restartedClock.sleeps, [2000]);
    assert.equal(restarted.status(runId)?.status, 'completed');
  } finally {
    restartedStore?.connection?.close?.();
    firstStore?.connection?.close?.();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unknown executor outcome becomes UNKNOWN_OUTCOME, halts dependents, and never retries blindly', async () => {
  const { scheduler, executor, store, registry } = makeHarness({
    outcomes: { 'write-1': { outcome: 'unknown' } }
  });
  const plan = planTestBatch([
    { id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' },
    { id: 'write-2', catalogId: 'test-publish', package: 'demo-pkg', dependsOn: ['write-1'] }
  ]);
  const { runId } = await scheduler.start(plan);
  const status = scheduler.status(runId);
  assert.ok(status);
  assert.equal(status.status, 'interrupted');
  assert.equal(statesOf(status)['write-1'], 'UNKNOWN_OUTCOME');
  assert.equal(statesOf(status)['write-2'], 'DISCOVERED');
  assert.equal(executor.calls.length, 1, 'exactly one attempt, zero blind retries');
  assert.equal(registry.calls.length, 0, 'no automatic reconciliation inside the run');
  const note = store.getOperation(runId, 'write-1')?.stateNote ?? '';
  assert.match(note, /reconciliation required|possible write/i);
});

test('confirmed digest mismatch becomes POSTCONDITION_MISMATCH: run quarantined, dependent blocked, no retry', async () => {
  const { scheduler, executor, store } = makeHarness({
    outcomes: { 'write-1': { outcome: 'succeeded', digest: 'sha256:observed-wrong' } }
  });
  const plan = planTestBatch([
    { id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' },
    { id: 'write-2', catalogId: 'test-publish', package: 'demo-pkg', dependsOn: ['write-1'] }
  ]);
  const { runId } = await scheduler.start(plan, { expectedDigests: { 'write-1': 'sha256:approved' } });
  const status = scheduler.status(runId);
  assert.ok(status);
  assert.equal(status.status, 'quarantined');
  assert.equal(statesOf(status)['write-1'], 'POSTCONDITION_MISMATCH');
  assert.equal(statesOf(status)['write-2'], 'BLOCKED_BY_POLICY');
  assert.equal(executor.calls.length, 1, 'no automatic retry after confirmed mismatch');
  const blockedNote = store.getOperation(runId, 'write-2')?.stateNote ?? '';
  assert.match(blockedNote, /quarantin/i);
});

test('quarantined run cannot be resumed without explicit user-directed remediation', async () => {
  const { scheduler, executor } = makeHarness({
    outcomes: { 'write-1': { outcome: 'succeeded', digest: 'sha256:observed-wrong' } }
  });
  const plan = planTestBatch([{ id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' }]);
  const { runId } = await scheduler.start(plan, { expectedDigests: { 'write-1': 'sha256:approved' } });
  const report = await scheduler.resume(runId);
  assert.equal(report.continued, false);
  assert.equal(report.runStatus, 'quarantined');
  assert.equal(executor.calls.length, 1);
});

test('matching digest passes verification and the op reaches SUCCEEDED', async () => {
  const { scheduler, executor } = makeHarness({
    outcomes: { 'write-1': { outcome: 'succeeded', digest: 'sha256:approved' } }
  });
  const plan = planTestBatch([{ id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' }]);
  const { runId } = await scheduler.start(plan, { expectedDigests: { 'write-1': 'sha256:approved' } });
  assert.equal(scheduler.status(runId)?.status, 'completed');
  assert.equal(scheduler.status(runId)?.operations[0]?.state, 'SUCCEEDED');
  assert.equal(executor.calls.length, 1);
});

test('executor blockedByPolicy outcome persists BLOCKED_BY_POLICY before any remote write', async () => {
  const { scheduler, store, executor } = makeHarness({
    outcomes: { 'write-1': { outcome: 'blockedByPolicy', summary: 'local policy denied publish' } }
  });
  const plan = planTestBatch([{ id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' }]);
  const { runId } = await scheduler.start(plan);
  assert.equal(store.getOperation(runId, 'write-1')?.state, 'BLOCKED_BY_POLICY');
  const trail = store.getTransitions(runId, 'write-1').map((t) => t.to);
  assert.ok(!trail.includes('VERIFYING'), 'no verification after policy denial');
  assert.equal(executor.calls.length, 1);
});

test('needsUserAction outcome halts the run and persists NEEDS_USER_ACTION', async () => {
  const { scheduler, executor, store } = makeHarness({
    outcomes: { 'write-1': { outcome: 'needsUserAction', summary: 'otp required' } }
  });
  const plan = planTestBatch([{ id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' }]);
  const { runId } = await scheduler.start(plan);
  assert.equal(store.getOperation(runId, 'write-1')?.state, 'NEEDS_USER_ACTION');
  assert.equal(scheduler.status(runId)?.status, 'interrupted');
  assert.equal(executor.calls.length, 1);
});

test('planned-only (unsupported catalog) operations are SKIPPED without touching the executor', async () => {
  const catalogWithUnsupported = [
    ...TEST_SCHEDULER_CATALOG,
    makeCatalogEntry({ id: 'test-unpublish', family: 'package', riskClass: 'destructive', status: 'unsupported' })
  ];
  const { scheduler, executor, store } = makeHarness();
  const plan = planTestBatch(
    [
      { id: 'real-read', catalogId: 'test-view', package: 'demo-pkg' },
      { id: 'planned-only', catalogId: 'test-unpublish', package: 'demo-pkg', dependsOn: ['real-read'] }
    ],
    { catalog: catalogWithUnsupported }
  );
  const { runId } = await scheduler.start(plan);
  assert.deepEqual(executor.calls.map((call) => call.request.operationId), ['real-read']);
  assert.equal(store.getOperation(runId, 'planned-only')?.state, 'SKIPPED');
  const trail = store.getTransitions(runId, 'planned-only').map((t) => t.to);
  assert.deepEqual(trail, ['SKIPPED']);
});

test('only read-only operations are recorded as repeatable', async () => {
  const { scheduler, store } = makeHarness();
  const plan = planTestBatch([
    { id: 'ro-1', catalogId: 'test-view', package: 'demo-pkg' },
    { id: 'sc-1', catalogId: 'test-trust-apply', package: 'demo-pkg', dependsOn: ['ro-1'] }
  ]);
  const { runId } = await scheduler.start(plan);
  const readOnly = store.getOperation(runId, 'ro-1');
  const stateChanging = store.getOperation(runId, 'sc-1');
  assert.ok(readOnly !== undefined && stateChanging !== undefined);
  assert.equal(readOnly.isRepeatable, true, 'a read-only operation may be repeated');
  assert.equal(
    stateChanging.isRepeatable,
    false,
    'a state-changing write may have landed before an interrupt, so it must never be repeated blindly'
  );
});

test('resume reconciles UNKNOWN_OUTCOME via the Registry boundary BEFORE any retry, and shows non-repeatable ops', async () => {
  const { scheduler, executor, store, registry } = makeHarness({
    respond: (request) => (request.attempt === 1 ? { outcome: 'unknown' } : { outcome: 'succeeded' })
  });
  const plan = planTestBatch([{ id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' }]);
  const { runId } = await scheduler.start(plan);
  assert.equal(registry.calls.length, 0);
  const registryVerdict = createStrictRegistryBoundary({
    verdicts: { 'write-1': { applied: false } }
  });
  const restarted = new BatchScheduler({
    store: new SchedulerStore({ connection: store.connection }),
    executor: executor.executor,
    clock: new FakeClock(),
    registry: registryVerdict.boundary
  });
  const firstResume = await restarted.resume(runId);
  assert.equal(firstResume.continued, false);
  assert.equal(firstResume.requiresConfirmation, true);
  assert.deepEqual(firstResume.reconciliation, [
    { operationId: 'write-1', reconciled: true, verdict: 'not-applied', resultState: 'UNKNOWN_OUTCOME' }
  ]);
  assert.deepEqual(
    firstResume.nonRepeatableOperations.map((op) => op.operationId),
    ['write-1'],
    'destructive publish is non-repeatable and must be shown before continuing'
  );
  assert.equal(executor.calls.length, 1, 'confirmation gate holds: no second attempt yet');

  const finalResume = await restarted.resume(runId, { confirmResume: true });
  assert.equal(finalResume.continued, true);
  assert.equal(executor.calls.length, 2, 'exactly one reconciled retry');
  assert.equal(registryVerdict.calls.length, 1);
  const status = restarted.status(runId);
  assert.equal(status?.status, 'completed');
  assert.equal(statesOf(status)['write-1'], 'SUCCEEDED');
});

test('unavailable Registry read-back during resume keeps UNKNOWN_OUTCOME and never retries', async () => {
  const { scheduler, executor, store } = makeHarness({
    outcomes: { 'write-1': { outcome: 'unknown' } }
  });
  const plan = planTestBatch([{ id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' }]);
  const { runId } = await scheduler.start(plan);
  void store;

  const unavailableRegistry = createStrictRegistryBoundary({ unavailable: ['write-1'] });
  const restarted = new BatchScheduler({
    store: new SchedulerStore({ connection: store.connection }),
    executor: executor.executor,
    clock: new FakeClock(),
    registry: unavailableRegistry.boundary
  });
  const report = await restarted.resume(runId);
  assert.equal(report.continued, false);
  assert.equal(report.requiresConfirmation, true);
  assert.deepEqual(report.reconciliation, [
    { operationId: 'write-1', reconciled: false, verdict: 'registry-unavailable', resultState: 'UNKNOWN_OUTCOME' }
  ]);
  assert.equal(executor.calls.length, 1, 'no retry while read-back is unavailable');
  const evenAfterConfirm = await restarted.resume(runId, { confirmResume: true });
  assert.equal(evenAfterConfirm.continued, true);
  assert.equal(executor.calls.length, 1, 'still no retry: unreconciled UNKNOWN_OUTCOME must not re-execute');
  assert.equal(restarted.status(runId)?.status, 'interrupted');
});

test('reconciled applied-verified verdict completes the op WITHOUT re-executing it', async () => {
  const { scheduler, executor, store } = makeHarness({
    outcomes: { 'write-1': { outcome: 'unknown' } }
  });
  const plan = planTestBatch([{ id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' }]);
  const { runId } = await scheduler.start(plan, { expectedDigests: { 'write-1': 'sha256:approved' } });

  const registryVerdict = createStrictRegistryBoundary({
    verdicts: { 'write-1': { applied: true, digestMatch: true, observedDigest: 'sha256:approved' } }
  });
  const restarted = new BatchScheduler({
    store: new SchedulerStore({ connection: store.connection }),
    executor: executor.executor,
    clock: new FakeClock(),
    registry: registryVerdict.boundary
  });
  const report = await restarted.resume(runId, { confirmResume: true });
  assert.equal(report.continued, true);
  assert.deepEqual(report.reconciliation, [
    { operationId: 'write-1', reconciled: true, verdict: 'applied-verified', resultState: 'SUCCEEDED' }
  ]);
  assert.equal(executor.calls.length, 1, 'no republish after verified read-back');
  const verifiedStatus = restarted.status(runId);
  assert.ok(verifiedStatus);
  assert.equal(statesOf(verifiedStatus)['write-1'], 'SUCCEEDED');
});

test('reconciled digest mismatch verdict becomes POSTCONDITION_MISMATCH and quarantines the run', async () => {
  const { scheduler, executor, store } = makeHarness({
    outcomes: { 'write-1': { outcome: 'unknown' } }
  });
  const plan = planTestBatch([
    { id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' },
    { id: 'write-2', catalogId: 'test-publish', package: 'demo-pkg', dependsOn: ['write-1'] }
  ]);
  const { runId } = await scheduler.start(plan, { expectedDigests: { 'write-1': 'sha256:approved' } });

  const registryVerdict = createStrictRegistryBoundary({
    verdicts: { 'write-1': { applied: true, digestMatch: false, observedDigest: 'sha256:other' } }
  });
  const restarted = new BatchScheduler({
    store: new SchedulerStore({ connection: store.connection }),
    executor: executor.executor,
    clock: new FakeClock(),
    registry: registryVerdict.boundary
  });
  const report = await restarted.resume(runId, { confirmResume: true });
  assert.deepEqual(report.reconciliation, [
    { operationId: 'write-1', reconciled: true, verdict: 'applied-digest-mismatch', resultState: 'POSTCONDITION_MISMATCH' }
  ]);
  const status = restarted.status(runId);
  assert.equal(status?.status, 'quarantined');
  assert.equal(statesOf(status)['write-2'], 'BLOCKED_BY_POLICY');
  assert.equal(executor.calls.length, 1);
});

test('cancel stops future queued writes immediately and never rolls back an in-flight outcome', async () => {
  let releaseWrite: ((result: ExecuteResult) => void) | undefined;
  const writeGate = new Promise<ExecuteResult>((resolve) => {
    releaseWrite = resolve;
  });
  const { scheduler, executor, store } = makeHarness({
    respond: (request) => (request.operationId === 'write-1' ? writeGate : { outcome: 'succeeded' })
  });
  const plan = planTestBatch([
    { id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' },
    { id: 'write-2', catalogId: 'test-publish', package: 'demo-pkg', dependsOn: ['write-1'] },
    { id: 'write-3', catalogId: 'test-publish', package: 'demo-pkg', dependsOn: ['write-2'] }
  ]);
  const pending = scheduler.start(plan);
  await settle();
  const runId = onlyRunId(store);

  const cancelReport = await scheduler.cancel(runId);
  assert.deepEqual(cancelReport.skippedOperations.sort(), ['write-2', 'write-3']);
  assert.deepEqual(cancelReport.untouchedOperations, [{ operationId: 'write-1', state: 'EXECUTING' }]);

  releaseWrite?.({ outcome: 'unknown' });
  await pending;
  assert.equal(executor.calls.length, 1, 'queued writes never reached the executor');
  assert.equal(store.getOperation(runId, 'write-1')?.state, 'UNKNOWN_OUTCOME', 'in-flight outcome recorded, no rollback');
  assert.equal(store.getOperation(runId, 'write-2')?.state, 'SKIPPED');
  assert.equal(store.getOperation(runId, 'write-3')?.state, 'SKIPPED');
  assert.equal(scheduler.status(runId)?.status, 'cancelled');
});

test('cancel of an unknown run id is a usage error', async () => {
  const { scheduler } = makeHarness();
  await assert.rejects(() => scheduler.cancel('run-000000000000'), SchedulerUsageError);
});

test('status of an unknown run id returns undefined', () => {
  const { scheduler } = makeHarness();
  assert.equal(scheduler.status('run-000000000000'), undefined);
});

test('read-only operations run with bounded concurrency', async () => {
  const active = new Set<string>();
  let maxActive = 0;
  const { scheduler } = makeHarness({
    respond: async (request) => {
      active.add(request.operationId);
      maxActive = Math.max(maxActive, active.size);
      await new Promise<void>((resolve) => setImmediate(resolve));
      active.delete(request.operationId);
      return { outcome: 'succeeded' };
    },
    readOnlyConcurrency: 2
  });
  const plan = planTestBatch([
    { id: 'read-1', catalogId: 'test-view', package: 'demo-pkg' },
    { id: 'read-2', catalogId: 'test-view', package: 'demo-pkg' },
    { id: 'read-3', catalogId: 'test-view', package: 'demo-pkg' }
  ]);
  await scheduler.start(plan);
  assert.equal(maxActive, 2, 'read-only pool respects its bound of 2');
});

test('a trust op that ends UNKNOWN_OUTCOME records a conservative spacing anchor (FR-13/AC-9)', async () => {
  const { scheduler, store } = makeHarness({
    outcomes: { 'trust-1': { outcome: 'unknown' } }
  });
  const plan = planTestBatch([{ id: 'trust-1', catalogId: 'test-trust-apply', package: 'demo-pkg' }]);
  const { runId } = await scheduler.start(plan);
  assert.equal(store.getOperation(runId, 'trust-1')?.state, 'UNKNOWN_OUTCOME');
  assert.ok(store.latestTrustAppliedAt('demo-pkg'), 'anchor recorded even though the outcome is unknown');

  const clock2 = new FakeClock();
  const second = new BatchScheduler({
    store: new SchedulerStore({ connection: store.connection }),
    executor: createStrictOperationExecutor().executor,
    clock: clock2,
    registry: createStrictRegistryBoundary().boundary,
    catalog: TEST_SCHEDULER_CATALOG
  });
  const secondPlan = planTestBatch(
    [{ id: 'trust-2', catalogId: 'test-trust-apply', package: 'demo-pkg' }],
    { overrides: { batchId: 'batch-scheduler-test-2' } }
  );
  await second.start(secondPlan);
  assert.ok(clock2.sleeps.length >= 1 && (clock2.sleeps[0] ?? 0) >= 2000, 'next same-package trust op waits >= 2s');
});

test('reconciled applied-verified trust write anchors the spacing clock for later batches', async () => {
  const { scheduler, store } = makeHarness({
    outcomes: { 'trust-1': { outcome: 'unknown' } }
  });
  const plan = planTestBatch([{ id: 'trust-1', catalogId: 'test-trust-apply', package: 'demo-pkg' }]);
  const { runId } = await scheduler.start(plan);

  const registryVerdict = createStrictRegistryBoundary({
    verdicts: { 'trust-1': { applied: true, digestMatch: true, observedDigest: 'sha256:ok' } }
  });
  const clock2 = new FakeClock();
  const restarted = new BatchScheduler({
    store: new SchedulerStore({ connection: store.connection }),
    executor: createStrictOperationExecutor().executor,
    clock: clock2,
    registry: registryVerdict.boundary,
    catalog: TEST_SCHEDULER_CATALOG
  });
  const report = await restarted.resume(runId, { confirmResume: true });
  assert.equal(report.continued, true);
  assert.ok(store.latestTrustAppliedAt('demo-pkg'), 'registry-confirmed trust write anchors spacing');

  const clock3 = new FakeClock();
  const third = new BatchScheduler({
    store: new SchedulerStore({ connection: store.connection }),
    executor: createStrictOperationExecutor().executor,
    clock: clock3,
    registry: createStrictRegistryBoundary().boundary,
    catalog: TEST_SCHEDULER_CATALOG
  });
  const secondPlan = planTestBatch(
    [{ id: 'trust-2', catalogId: 'test-trust-apply', package: 'demo-pkg' }],
    { overrides: { batchId: 'batch-scheduler-test-2' } }
  );
  await third.start(secondPlan);
  assert.ok(clock3.sleeps.length >= 1 && (clock3.sleeps[0] ?? 0) >= 2000, 'same-package trust op waits >= 2s after reconciliation');
});

test('resume refuses an actively running run with a usage error', async () => {
  let releaseWrite: ((result: ExecuteResult) => void) | undefined;
  const writeGate = new Promise<ExecuteResult>((resolve) => {
    releaseWrite = resolve;
  });
  const { scheduler, store } = makeHarness({
    respond: (request) => (request.operationId === 'write-1' ? writeGate : { outcome: 'succeeded' })
  });
  const plan = planTestBatch([{ id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' }]);
  const pending = scheduler.start(plan);
  await settle();
  const runId = onlyRunId(store);
  await assert.rejects(() => scheduler.resume(runId), SchedulerUsageError);
  releaseWrite?.({ outcome: 'succeeded' });
  await pending;
  assert.equal(scheduler.status(runId)?.status, 'completed', 'the live run finished undisturbed');
});

test('cancel refuses a quarantined run instead of masking the quarantine', async () => {
  const { scheduler } = makeHarness({
    outcomes: { 'write-1': { outcome: 'succeeded', digest: 'sha256:wrong' } }
  });
  const plan = planTestBatch([{ id: 'write-1', catalogId: 'test-publish', package: 'demo-pkg' }]);
  const { runId } = await scheduler.start(plan, { expectedDigests: { 'write-1': 'sha256:approved' } });
  assert.equal(scheduler.status(runId)?.status, 'quarantined');
  await assert.rejects(() => scheduler.cancel(runId), SchedulerUsageError);
  assert.equal(scheduler.status(runId)?.status, 'quarantined', 'quarantine semantics remain queryable');
});
