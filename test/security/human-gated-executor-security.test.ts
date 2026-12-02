// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createHumanGatedExecutor } from '../../src/human-gated-executor.js';
import type { ChallengeRunResult } from '../../src/real-challenge.js';
import type { ExecuteRequest } from '../../src/scheduler.js';

const REQUEST: ExecuteRequest = {
  runId: 'run-1',
  operationId: 'op-1',
  catalogId: 'npm-stage-approve',
  packageName: 'disposable-pkg',
  riskClass: 'state-changing',
  attempt: 1
};

function result(state: ChallengeRunResult['state']): ChallengeRunResult {
  return { state, argv: ['stage', 'approve', 'st-1'], notes: [], npmExitCode: 0 };
}

test('default instance blocks all writes with zero process calls', async () => {
  let calls = 0;
  const executor = createHumanGatedExecutor({
    runChallenge: async () => { calls += 1; return result('COMPLETED'); }
  });
  const out = await executor.execute(REQUEST);
  assert.equal(out.outcome, 'blockedByPolicy');
  assert.equal(calls, 0);
});

test('secret-bearing argv is blocked and never reaches the challenge runner', async () => {
  const secrets = ['ghp_abcdefghijklmnopqrstuvwxyz', 'sk-abc123def456', 'github_pat_abc123DEF456'];
  for (const secret of secrets) {
    let calls = 0;
    const executor = createHumanGatedExecutor({
      allowWrites: true,
      argvProvider: () => ['publish', '--token', secret],
      challenge: { enabled: true },
      runChallenge: async () => { calls += 1; return result('COMPLETED'); }
    });
    const out = await executor.execute(REQUEST);
    assert.equal(out.outcome, 'blockedByPolicy');
    assert.equal(calls, 0);
  }
});

test('newline-injected argv is blocked (no argument/shell injection)', async () => {
  let calls = 0;
  const executor = createHumanGatedExecutor({
    allowWrites: true,
    argvProvider: () => ['publish', '--description', 'ok\nrm -rf /'],
    challenge: { enabled: true },
    runChallenge: async () => { calls += 1; return result('COMPLETED'); }
  });
  const out = await executor.execute(REQUEST);
  assert.equal(out.outcome, 'blockedByPolicy');
  assert.equal(calls, 0);
});

test('no UIA automation or raw process/network API in source', () => {
  const src = readFileSync('src/human-gated-executor.ts', 'utf8');
  const code = src.split('\n').filter((line) => !line.trimStart().startsWith('*') && !line.trimStart().startsWith('//')).join('\n');
  for (const forbidden of [
    'UiaDriver',
    'windows-ui-automation-adapter',
    'createStreamingNpmPtyRunner',
    'child_process',
    'node:child_process',
    'fetch(',
    'spawn('
  ]) {
    assert.equal(code.includes(forbidden), false, `executable code must not contain ${forbidden}`);
  }
  assert.match(code, /runRealChallenge/);
});

test('unresolved outcome is never reported as succeeded', async () => {
  for (const state of ['BROWSER_DISPATCHED', 'FAILED'] as const) {
    const executor = createHumanGatedExecutor({
      allowWrites: true,
      argvProvider: () => ['stage', 'approve', 'st-1'],
      challenge: { enabled: true },
      preWriteCheck: () => ({ ok: true }),
      runChallenge: async () => result(state)
    });
    const out = await executor.execute(REQUEST);
    assert.notEqual(out.outcome, 'succeeded');
    assert.equal(out.outcome, 'unknown');
  }
});
