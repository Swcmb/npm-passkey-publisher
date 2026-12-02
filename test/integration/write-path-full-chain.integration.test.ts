// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Hermetic full-chain integration test for the P1 write path:
 *
 *   approval document -> approved argv provider -> human-gated executor
 *     -> risk-class router -> batch scheduler -> registry read-back reconciliation
 *
 * NO real npm process, system browser, passkey, or Registry write is touched:
 * the challenge runner is a recording stub and the registry boundary is a fake.
 * This proves gating + state-machine correctness ONLY. It is NOT real-service
 * verification; the user-run runbook lives in devnotes/P1-real-service-runbook.md.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createHumanGatedExecutor } from '../../src/human-gated-executor.js';
import type { ChallengeRunOptions, ChallengeRunResult } from '../../src/real-challenge.js';
import {
  BatchScheduler,
  type RegistryReconcileVerdict,
  type RunStatusReport
} from '../../src/scheduler.js';
import { SchedulerStore } from '../../src/scheduler-store.js';
import { createApprovedArgvProvider, parseWriteApproval } from '../../src/write-argv-approval.js';
import { createWritePathRouter, writePathPolicyFromEnv } from '../../src/write-path-router.js';
import {
  FakeClock,
  createStrictOperationExecutor,
  createStrictRegistryBoundary
} from '../fakes/strict-scheduler-boundaries.js';
import { planTestBatch, TEST_SCHEDULER_CATALOG } from '../fixtures/scheduler-plan.js';

const WRITE_OP = 'op-publish';
const READ_OP = 'op-view';
const APPROVED_ARGV = ['publish', '--provenance'];

function approvalDocJson(): string {
  return JSON.stringify({
    version: 1,
    writes: {
      [WRITE_OP]: { catalogId: 'test-publish', package: 'demo-pkg', argv: APPROVED_ARGV }
    }
  });
}

function plan() {
  return planTestBatch([
    { id: WRITE_OP, catalogId: 'test-publish', package: 'demo-pkg' },
    { id: READ_OP, catalogId: 'test-view' }
  ]);
}

interface ChainOptions {
  approvalJson?: string;
  /** Opens both the batch-write gate and the challenge gate. Default true. */
  gatesOpen?: boolean;
  challengeState?: ChallengeRunResult['state'];
  registryVerdict?: RegistryReconcileVerdict;
}

function makeChain(options: ChainOptions = {}) {
  const gatesOpen = options.gatesOpen ?? true;
  const connection = new DatabaseSync(':memory:');
  const store = new SchedulerStore({ connection });
  const challengeCalls: Array<{ argv: readonly string[]; options: ChallengeRunOptions }> = [];
  const challengeState = options.challengeState ?? 'COMPLETED';

  const provider = createApprovedArgvProvider(parseWriteApproval(options.approvalJson));
  const writeExecutor = createHumanGatedExecutor({
    allowWrites: gatesOpen,
    challenge: { enabled: gatesOpen },
    ...(provider === undefined ? {} : { argvProvider: provider }),
    preWriteCheck: () => ({ ok: true }),
    runChallenge: async (argv, challengeOptions) => {
      challengeCalls.push({ argv, options: challengeOptions });
      return {
        state: challengeState,
        argv: [...argv],
        notes: [],
        npmExitCode: challengeState === 'COMPLETED' ? 0 : 1
      };
    }
  });

  const readExec = createStrictOperationExecutor({
    outcomes: { [READ_OP]: { outcome: 'succeeded' as const, summary: 'read ok' } }
  });
  const policy = writePathPolicyFromEnv(gatesOpen
    ? { NPM_PASSKEY_BATCH_WRITE: '1', NPM_PASSKEY_REAL_CHALLENGE: '1' }
    : {});
  const router = createWritePathRouter({
    readExecutor: readExec.executor,
    writeExecutor,
    policy
  });

  const registry = createStrictRegistryBoundary(
    options.registryVerdict === undefined
      ? {}
      : { verdicts: { [WRITE_OP]: options.registryVerdict } }
  );
  const scheduler = new BatchScheduler({
    store,
    executor: router,
    clock: new FakeClock(),
    registry: registry.boundary,
    catalog: TEST_SCHEDULER_CATALOG
  });

  return { connection, scheduler, challengeCalls, registry, readExec };
}

function stateOf(status: RunStatusReport, operationId: string): string {
  return status.operations.find((op) => op.operationId === operationId)!.state;
}

test('full chain: only the approved argv reaches the human gate; both ops succeed', async () => {
  const { connection, scheduler, challengeCalls, registry } = makeChain({
    approvalJson: approvalDocJson(),
    gatesOpen: true
  });
  try {
    const { runId } = await scheduler.start(plan());
    const status = scheduler.status(runId)!;
    assert.equal(stateOf(status, WRITE_OP), 'SUCCEEDED');
    assert.equal(stateOf(status, READ_OP), 'SUCCEEDED');
    assert.equal(status.status, 'completed');
    assert.equal(challengeCalls.length, 1, 'the human gate ran exactly once');
    assert.deepEqual(challengeCalls[0]!.argv, APPROVED_ARGV, 'only the approved argv reached the gate');
    assert.equal(challengeCalls[0]!.options.enabled, true);
    assert.equal(registry.calls.length, 0, 'a confirmed write needs no reconciliation');
  } finally {
    connection.close();
  }
});

test('unresolved human gate -> UNKNOWN_OUTCOME -> reconciled SUCCEEDED with no replay', async () => {
  const { connection, scheduler, challengeCalls, registry } = makeChain({
    approvalJson: approvalDocJson(),
    gatesOpen: true,
    challengeState: 'FAILED', // npm exited non-zero after a possible write: outcome unresolved
    registryVerdict: { applied: true, digestMatch: true, observedDigest: 'sha512-hermetic' }
  });
  try {
    const { runId } = await scheduler.start(plan());
    let status = scheduler.status(runId)!;
    assert.equal(stateOf(status, WRITE_OP), 'UNKNOWN_OUTCOME');
    assert.equal(status.status, 'interrupted');
    assert.equal(challengeCalls.length, 1);

    const report = await scheduler.resume(runId, { confirmResume: true });
    const decision = report.reconciliation.find((d) => d.operationId === WRITE_OP)!;
    assert.equal(decision.verdict, 'applied-verified');
    assert.equal(decision.resultState, 'SUCCEEDED');
    status = scheduler.status(runId)!;
    assert.equal(stateOf(status, WRITE_OP), 'SUCCEEDED');
    assert.equal(status.status, 'completed');
    assert.equal(challengeCalls.length, 1, 'reconciliation must never replay the write');
    assert.equal(registry.calls.length, 1, 'registry read-back ran exactly once');
  } finally {
    connection.close();
  }
});

test('no approval document -> write blocked, zero challenge calls, zero registry reads', async () => {
  const { connection, scheduler, challengeCalls, registry, readExec } = makeChain({
    gatesOpen: true // both gates open, but no document -> no argv provider
  });
  try {
    const { runId } = await scheduler.start(plan());
    const status = scheduler.status(runId)!;
    assert.equal(stateOf(status, WRITE_OP), 'BLOCKED_BY_POLICY');
    assert.equal(stateOf(status, READ_OP), 'SUCCEEDED');
    assert.equal(challengeCalls.length, 0, 'no challenge without an approval document');
    assert.equal(registry.calls.length, 0);
    assert.equal(readExec.calls.length, 1, 'only the read-only op reached the read executor');
  } finally {
    connection.close();
  }
});

test('closed write gate blocks a write even with a valid approval document', async () => {
  const { connection, scheduler, challengeCalls, registry } = makeChain({
    approvalJson: approvalDocJson(),
    gatesOpen: false
  });
  try {
    const { runId } = await scheduler.start(plan());
    const status = scheduler.status(runId)!;
    assert.equal(stateOf(status, WRITE_OP), 'BLOCKED_BY_POLICY');
    assert.equal(challengeCalls.length, 0, 'no challenge while the gate is closed');
    assert.equal(registry.calls.length, 0);
  } finally {
    connection.close();
  }
});

test('digest mismatch on read-back quarantines instead of claiming success', async () => {
  const { connection, scheduler, challengeCalls } = makeChain({
    approvalJson: approvalDocJson(),
    gatesOpen: true,
    challengeState: 'FAILED',
    registryVerdict: { applied: true, digestMatch: false, observedDigest: 'sha512-unexpected' }
  });
  try {
    const { runId } = await scheduler.start(plan());
    assert.equal(stateOf(scheduler.status(runId)!, WRITE_OP), 'UNKNOWN_OUTCOME');
    const report = await scheduler.resume(runId, { confirmResume: true });
    const decision = report.reconciliation.find((d) => d.operationId === WRITE_OP)!;
    assert.equal(decision.verdict, 'applied-digest-mismatch');
    assert.equal(decision.resultState, 'POSTCONDITION_MISMATCH');
    assert.equal(stateOf(scheduler.status(runId)!, WRITE_OP), 'POSTCONDITION_MISMATCH');
    assert.equal(scheduler.status(runId)!.status, 'quarantined');
    assert.equal(challengeCalls.length, 1, 'no republish after a postcondition mismatch');
  } finally {
    connection.close();
  }
});
