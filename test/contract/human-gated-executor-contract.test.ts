// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHumanGatedExecutor } from '../../src/human-gated-executor.js';
import type { ChallengeRunResult } from '../../src/real-challenge.js';
import type { ExecuteRequest, OperationExecutor } from '../../src/scheduler.js';

/**
 * Contract: the human-gated executor honours the OperationExecutor interface
 * that BatchScheduler consumes. These tests pin the observable contract at
 * the boundary without starting a real PTY or browser.
 */
function request(overrides: Partial<ExecuteRequest> = {}): ExecuteRequest {
  return {
    runId: 'run-1',
    operationId: 'op-1',
    catalogId: 'npm-stage-approve',
    packageName: 'disposable-pkg',
    riskClass: 'state-changing',
    attempt: 1,
    ...overrides
  };
}

function challengeResult(state: ChallengeRunResult['state']): ChallengeRunResult {
  return { state, argv: ['stage', 'approve', 'st-1'], notes: [], npmExitCode: 0 };
}

test('is a valid OperationExecutor: execute returns a promise of ExecuteResult', async () => {
  const executor: OperationExecutor = createHumanGatedExecutor({
    allowWrites: true,
    argvProvider: () => ['stage', 'approve', 'st-1'],
    challenge: { enabled: true },
    preWriteCheck: () => ({ ok: true }),
    runChallenge: async () => challengeResult('COMPLETED')
  });
  const promise = executor.execute(request());
  assert.ok(promise instanceof Promise);
  const out = await promise;
  assert.equal(out.outcome, 'succeeded');
});

test('serial writes: argv provider and runner are invoked once per operation in order', async () => {
  const seen: string[] = [];
  const executor = createHumanGatedExecutor({
    allowWrites: true,
    argvProvider: (req) => { seen.push(`argv:${req.operationId}`); return ['stage', 'approve', req.operationId]; },
    challenge: { enabled: true },
    preWriteCheck: () => ({ ok: true }),
    runChallenge: async (argv) => { seen.push(`run:${argv[2]}`); return challengeResult('COMPLETED'); }
  });
  await executor.execute(request({ operationId: 'op-a' }));
  await executor.execute(request({ operationId: 'op-b' }));
  assert.deepEqual(seen, ['argv:op-a', 'run:op-a', 'argv:op-b', 'run:op-b']);
});

test('a read-only-shaped request is not special-cased into a silent write', async () => {
  let ran = false;
  const executor = createHumanGatedExecutor({
    allowWrites: true,
    argvProvider: () => ['version'],
    challenge: { enabled: true },
    preWriteCheck: () => ({ ok: true }),
    runChallenge: async () => { ran = true; return challengeResult('COMPLETED'); }
  });
  // Even a read-shaped argv still goes through the human challenge gate rather
  // than being executed as an unauthenticated side-effect-free shortcut.
  const out = await executor.execute(request({ catalogId: 'npm-version', riskClass: 'read-only' }));
  assert.equal(out.outcome, 'succeeded');
  assert.equal(ran, true);
});

test('unknown outcome carries no fabricated digest', async () => {
  const executor = createHumanGatedExecutor({
    allowWrites: true,
    argvProvider: () => ['publish'],
    challenge: { enabled: true },
    preWriteCheck: () => ({ ok: true }),
    runChallenge: async () => challengeResult('FAILED')
  });
  const out = await executor.execute(request({ catalogId: 'npm-publish', riskClass: 'destructive' }));
  assert.equal(out.outcome, 'unknown');
  assert.equal(out.digest, undefined);
});

test('blocked outcomes never run the challenge and never claim success', async () => {
  let calls = 0;
  const executor = createHumanGatedExecutor({
    allowWrites: false,
    argvProvider: () => ['publish'],
    challenge: { enabled: true },
    runChallenge: async () => { calls += 1; return challengeResult('COMPLETED'); }
  });
  for (const state of ['COMPLETED', 'NO_CHALLENGE_REQUIRED'] as const) {
    assert.equal(state === 'COMPLETED' || state === 'NO_CHALLENGE_REQUIRED', true);
  }
  const out = await executor.execute(request({ catalogId: 'npm-publish', riskClass: 'destructive' }));
  assert.equal(out.outcome, 'blockedByPolicy');
  assert.equal(calls, 0);
});
