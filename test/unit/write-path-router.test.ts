// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ExecuteRequest, ExecuteResult, OperationExecutor } from '../../src/scheduler.js';
import {
  BATCH_WRITE_ENV,
  createWritePathRouter,
  writePathPolicyFromEnv
} from '../../src/write-path-router.js';
import { REAL_CHALLENGE_ENV } from '../../src/real-challenge.js';

function request(riskClass: string): ExecuteRequest {
  return {
    runId: 'run-1',
    operationId: 'op-1',
    catalogId: 'npm-version',
    riskClass,
    attempt: 1
  };
}

function countingExecutor(outcome: ExecuteResult['outcome'] = 'succeeded'): {
  execute: OperationExecutor['execute'];
  calls: ExecuteRequest[];
} {
  const calls: ExecuteRequest[] = [];
  return {
    calls,
    execute: async (req: ExecuteRequest): Promise<ExecuteResult> => {
      calls.push(req);
      return Object.freeze({ outcome });
    }
  };
}

test('read-only operations always route to the read executor', async () => {
  const read = countingExecutor();
  const write = countingExecutor();
  const router = createWritePathRouter({
    readExecutor: read,
    writeExecutor: write,
    policy: { allowWrites: false }
  });
  const out = await router.execute(request('read-only'));
  assert.equal(out.outcome, 'succeeded');
  assert.equal(read.calls.length, 1);
  assert.equal(write.calls.length, 0);
});

test('writes are blocked by default and never reach the write executor', async () => {
  const write = countingExecutor();
  const router = createWritePathRouter({
    readExecutor: countingExecutor(),
    writeExecutor: write,
    policy: { allowWrites: false }
  });
  const out = await router.execute(request('state-changing'));
  assert.equal(out.outcome, 'blockedByPolicy');
  assert.equal(write.calls.length, 0);
});

test('destructive writes are blocked too', async () => {
  const write = countingExecutor();
  const router = createWritePathRouter({
    readExecutor: countingExecutor(),
    writeExecutor: write,
    policy: { allowWrites: false }
  });
  assert.equal((await router.execute(request('destructive'))).outcome, 'blockedByPolicy');
  assert.equal(write.calls.length, 0);
});

test('gate open without a write executor stays blocked (no argv invented)', async () => {
  const router = createWritePathRouter({
    readExecutor: countingExecutor(),
    policy: { allowWrites: true }
  });
  const out = await router.execute(request('state-changing'));
  assert.equal(out.outcome, 'blockedByPolicy');
  assert.match(out.summary ?? '', /never invents npm argv/);
});

test('gate open with an injected write executor delegates writes', async () => {
  const write = countingExecutor('unknown');
  const router = createWritePathRouter({
    readExecutor: countingExecutor(),
    writeExecutor: write,
    policy: { allowWrites: true }
  });
  const out = await router.execute(request('state-changing'));
  assert.equal(out.outcome, 'unknown');
  assert.equal(write.calls.length, 1);
  assert.equal(write.calls[0]?.operationId, 'op-1');
});

test('blocked summaries are redacted and carry no secret', async () => {
  const router = createWritePathRouter({
    readExecutor: countingExecutor(),
    policy: { allowWrites: false }
  });
  const out = await router.execute(request('state-changing'));
  assert.ok(!(out.summary ?? '').includes('ghp_'));
  assert.match(out.summary ?? '', /writes are disabled/);
});

test('writePathPolicyFromEnv requires BOTH batch-write and challenge gates', () => {
  assert.equal(writePathPolicyFromEnv({}).allowWrites, false);
  assert.equal(writePathPolicyFromEnv({ [BATCH_WRITE_ENV]: '1' }).allowWrites, false);
  assert.equal(writePathPolicyFromEnv({ [REAL_CHALLENGE_ENV]: '1' }).allowWrites, false);
  assert.equal(
    writePathPolicyFromEnv({ [BATCH_WRITE_ENV]: '1', [REAL_CHALLENGE_ENV]: '1' }).allowWrites,
    true
  );
  // Any non-'1' value keeps the gate closed.
  assert.equal(
    writePathPolicyFromEnv({ [BATCH_WRITE_ENV]: 'true', [REAL_CHALLENGE_ENV]: '1' }).allowWrites,
    false
  );
});

test('router is frozen and cannot be mutated', () => {
  const router = createWritePathRouter({
    readExecutor: countingExecutor(),
    policy: { allowWrites: false }
  });
  assert.equal(Object.isFrozen(router), true);
});
