// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChallengeRunOptions, ChallengeRunResult } from '../../src/real-challenge.js';
import {
  createHumanGatedExecutor,
  type HumanGatedExecutorOptions
} from '../../src/human-gated-executor.js';
import type { ExecuteRequest } from '../../src/scheduler.js';

const REQUEST: ExecuteRequest = {
  runId: 'run-1',
  operationId: 'op-1',
  catalogId: 'npm-stage-approve',
  packageName: 'disposable-pkg',
  riskClass: 'state-changing',
  attempt: 1
};
const ARGV = ['stage', 'approve', 'stage-id-1234'];

function result(state: ChallengeRunResult['state']): ChallengeRunResult {
  return { state, argv: ARGV, notes: [], npmExitCode: state === 'COMPLETED' ? 0 : 1 };
}

function withResult(state: ChallengeRunResult['state']): HumanGatedExecutorOptions {
  return {
    allowWrites: true,
    argvProvider: () => ARGV,
    challenge: { enabled: true },
    preWriteCheck: () => ({ ok: true }),
    runChallenge: async () => result(state)
  };
}

test('gate closed by default: blocked, no challenge runner call', async () => {
  let calls = 0;
  const executor = createHumanGatedExecutor({
    argvProvider: () => ARGV,
    challenge: { enabled: true },
    runChallenge: async () => { calls += 1; return result('COMPLETED'); }
  });
  const out = await executor.execute(REQUEST);
  assert.equal(out.outcome, 'blockedByPolicy');
  assert.equal(calls, 0);
  assert.match(out.summary ?? '', /allowWrites/);
});

test('no argv provider: blocked, no challenge runner call', async () => {
  let calls = 0;
  const executor = createHumanGatedExecutor({
    allowWrites: true,
    challenge: { enabled: true },
    runChallenge: async () => { calls += 1; return result('COMPLETED'); }
  });
  const out = await executor.execute(REQUEST);
  assert.equal(out.outcome, 'blockedByPolicy');
  assert.equal(calls, 0);
});

test('challenge gate closed: blocked, no challenge runner call', async () => {
  let calls = 0;
  const executor = createHumanGatedExecutor({
    allowWrites: true,
    argvProvider: () => ARGV,
    challenge: { enabled: false },
    runChallenge: async () => { calls += 1; return result('COMPLETED'); }
  });
  const out = await executor.execute(REQUEST);
  assert.equal(out.outcome, 'blockedByPolicy');
  assert.equal(calls, 0);
  assert.match(out.summary ?? '', /challenge gate is closed/);
});

test('COMPLETED and NO_CHALLENGE_REQUIRED map to succeeded', async () => {
  for (const state of ['COMPLETED', 'NO_CHALLENGE_REQUIRED'] as const) {
    const out = await createHumanGatedExecutor(withResult(state)).execute(REQUEST);
    assert.equal(out.outcome, 'succeeded');
  }
});

test('NOT_ATTEMPTED and UNAVAILABLE map to blockedByPolicy', async () => {
  for (const state of ['NOT_ATTEMPTED', 'UNAVAILABLE'] as const) {
    const out = await createHumanGatedExecutor(withResult(state)).execute(REQUEST);
    assert.equal(out.outcome, 'blockedByPolicy');
  }
});

test('BROWSER_DISPATCHED and FAILED map to unknown (reconciliation required)', async () => {
  for (const state of ['BROWSER_DISPATCHED', 'FAILED'] as const) {
    const out = await createHumanGatedExecutor(withResult(state)).execute(REQUEST);
    assert.equal(out.outcome, 'unknown');
    assert.match(out.summary ?? '', /unresolved write outcome/);
  }
});

test('challenge runner throwing maps to unknown, never succeeded', async () => {
  const executor = createHumanGatedExecutor({
    allowWrites: true,
    argvProvider: () => ARGV,
    challenge: { enabled: true },
    preWriteCheck: () => ({ ok: true }),
    runChallenge: async () => { throw new Error('pty died'); }
  });
  const out = await executor.execute(REQUEST);
  assert.equal(out.outcome, 'unknown');
  assert.match(out.summary ?? '', /challenge runner failed/);
});

test('secret-bearing or empty argv is blocked and redacted', async () => {
  let calls = 0;
  const executor = createHumanGatedExecutor({
    allowWrites: true,
    argvProvider: () => ['stage', 'approve', 'ghp_secrettoken123'],
    challenge: { enabled: true },
    runChallenge: async () => { calls += 1; return result('COMPLETED'); }
  });
  const out = await executor.execute(REQUEST);
  assert.equal(out.outcome, 'blockedByPolicy');
  assert.equal(calls, 0);
  assert.ok(!(out.summary ?? '').includes('ghp_secrettoken123'));
});

test('argv provider receives only approved request fields', async () => {
  let seen: unknown;
  const executor = createHumanGatedExecutor({
    allowWrites: true,
    argvProvider: (req) => { seen = req; return ARGV; },
    challenge: { enabled: true },
    preWriteCheck: () => ({ ok: true }),
    runChallenge: async () => result('COMPLETED')
  });
  await executor.execute(REQUEST);
  assert.deepEqual(seen, {
    runId: 'run-1',
    operationId: 'op-1',
    catalogId: 'npm-stage-approve',
    packageName: 'disposable-pkg',
    attempt: 1
  });
});

test('challenge options are forwarded verbatim', async () => {
  let forwarded: ChallengeRunOptions | undefined;
  const challenge: ChallengeRunOptions = { enabled: true, browser: 'chrome', timeoutMs: 1000 };
  const executor = createHumanGatedExecutor({
    allowWrites: true,
    argvProvider: () => ARGV,
    challenge,
    preWriteCheck: () => ({ ok: true }),
    runChallenge: async (_argv, opts) => { forwarded = opts; return result('COMPLETED'); }
  });
  await executor.execute(REQUEST);
  assert.deepEqual(forwarded, challenge);
});

test('a refusing pre-write check blocks the write and never starts the ceremony', async () => {
  let runnerCalls = 0;
  let checkCalls = 0;
  const executor = createHumanGatedExecutor({
    allowWrites: true,
    argvProvider: () => ARGV,
    challenge: { enabled: true },
    preWriteCheck: () => { checkCalls += 1; return { ok: false, detail: 'staged digest does not match the approved digest' }; },
    runChallenge: async () => { runnerCalls += 1; return result('COMPLETED'); }
  });
  const out = await executor.execute(REQUEST);
  assert.equal(out.outcome, 'blockedByPolicy');
  assert.match(out.summary ?? '', /pre-write check refused/);
  assert.equal(checkCalls, 1, 'the check runs exactly once');
  assert.equal(runnerCalls, 0, 'no passkey ceremony may start');
});

test('a passing pre-write check receives the exact argv and lets the ceremony run', async () => {
  let seenArgv: readonly string[] | undefined;
  let runnerCalls = 0;
  const executor = createHumanGatedExecutor({
    allowWrites: true,
    argvProvider: () => ARGV,
    challenge: { enabled: true },
    preWriteCheck: (_request, argv) => { seenArgv = argv; return { ok: true }; },
    runChallenge: async () => { runnerCalls += 1; return result('COMPLETED'); }
  });
  const out = await executor.execute(REQUEST);
  assert.equal(out.outcome, 'succeeded');
  assert.deepEqual(seenArgv, ARGV);
  assert.equal(runnerCalls, 1);
});

test('the pre-write check is skipped when an earlier gate already blocks', async () => {
  let checkCalls = 0;
  const executor = createHumanGatedExecutor({
    allowWrites: false,
    argvProvider: () => ARGV,
    challenge: { enabled: true },
    preWriteCheck: () => { checkCalls += 1; return { ok: true }; },
    runChallenge: async () => result('COMPLETED')
  });
  const out = await executor.execute(REQUEST);
  assert.equal(out.outcome, 'blockedByPolicy');
  assert.equal(checkCalls, 0, 'a closed gate must short-circuit before any check');
});


test('missing Stage preflight blocks before the human challenge runner', async () => {
  let runnerCalls = 0;
  const executor = createHumanGatedExecutor({
    allowWrites: true,
    argvProvider: () => ARGV,
    challenge: { enabled: true },
    runChallenge: async () => { runnerCalls += 1; return result('COMPLETED'); }
  });
  const out = await executor.execute(REQUEST);
  assert.equal(out.outcome, 'blockedByPolicy');
  assert.match(out.summary ?? '', /Stage preflight probe is unavailable/);
  assert.equal(runnerCalls, 0, 'a missing preflight must never reach Passkey');
});
