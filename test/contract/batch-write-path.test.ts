// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Contract: the P1 write-path skeleton keeps the public CLI at zero real-write
 * capability while providing a programmatic seam a future authorized caller
 * could configure. No real PTY, browser, registry, or passkey is involved.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHumanGatedExecutor } from '../../src/human-gated-executor.js';
import type { ChallengeRunResult } from '../../src/real-challenge.js';
import type { ExecuteRequest, OperationExecutor } from '../../src/scheduler.js';
import {
  BATCH_WRITE_ENV,
  createWritePathRouter,
  writePathPolicyFromEnv
} from '../../src/write-path-router.js';
import { REAL_CHALLENGE_ENV } from '../../src/real-challenge.js';

const CLI = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));

function writeRequest(overrides: Partial<ExecuteRequest> = {}): ExecuteRequest {
  return {
    runId: 'run-1',
    operationId: 'op-1',
    catalogId: 'npm-publish',
    packageName: '@fixture/core',
    riskClass: 'state-changing',
    attempt: 1,
    ...overrides
  };
}

function challengeResult(state: ChallengeRunResult['state']): ChallengeRunResult {
  return { state, argv: ['publish'], notes: [], npmExitCode: 0 };
}

test('composed router + human-gated executor: reads bypass the write gate entirely', async () => {
  let challengeCalls = 0;
  const catalogRead: OperationExecutor = Object.freeze({
    execute: async () => Object.freeze({ outcome: 'succeeded' as const, summary: 'read ok' })
  });
  const humanWrite = createHumanGatedExecutor({
    allowWrites: false,
    challenge: { enabled: false },
    runChallenge: async () => { challengeCalls += 1; return challengeResult('COMPLETED'); }
  });
  const router = createWritePathRouter({
    readExecutor: catalogRead,
    writeExecutor: humanWrite,
    policy: { allowWrites: false }
  });
  const out = await router.execute(writeRequest({ catalogId: 'npm-version', riskClass: 'read-only' }));
  assert.equal(out.outcome, 'succeeded');
  assert.equal(challengeCalls, 0);
});

test('gate closed: a write never reaches the challenge runner', async () => {
  let challengeCalls = 0;
  const humanWrite = createHumanGatedExecutor({
    allowWrites: true,
    argvProvider: () => ['publish'],
    challenge: { enabled: true },
    preWriteCheck: () => ({ ok: true }),
    runChallenge: async () => { challengeCalls += 1; return challengeResult('COMPLETED'); }
  });
  const router = createWritePathRouter({
    readExecutor: Object.freeze({ execute: async () => Object.freeze({ outcome: 'succeeded' as const }) }),
    writeExecutor: humanWrite,
    policy: { allowWrites: false }
  });
  const out = await router.execute(writeRequest());
  assert.equal(out.outcome, 'blockedByPolicy');
  assert.equal(challengeCalls, 0);
});

test('CLI shape: gate open but no argv provider -> blocked, zero real write', async () => {
  let challengeCalls = 0;
  // This mirrors cli.ts: allowWrites from policy, challenge enabled, NO argvProvider.
  const humanWrite = createHumanGatedExecutor({
    allowWrites: true,
    challenge: { enabled: true },
    runChallenge: async () => { challengeCalls += 1; return challengeResult('COMPLETED'); }
  });
  const router = createWritePathRouter({
    readExecutor: Object.freeze({ execute: async () => Object.freeze({ outcome: 'succeeded' as const }) }),
    writeExecutor: humanWrite,
    policy: writePathPolicyFromEnv({ [BATCH_WRITE_ENV]: '1', [REAL_CHALLENGE_ENV]: '1' })
  });
  const out = await router.execute(writeRequest());
  assert.equal(out.outcome, 'blockedByPolicy');
  assert.equal(challengeCalls, 0, 'no challenge -> no browser -> no passkey prompt from the CLI');
});

test('programmatic caller with an injected argv provider can drive the write seam (hermetic)', async () => {
  let challengeCalls = 0;
  const humanWrite = createHumanGatedExecutor({
    allowWrites: true,
    argvProvider: (req) => ['publish', req.packageName as string],
    challenge: { enabled: true },
    preWriteCheck: () => ({ ok: true }),
    runChallenge: async () => { challengeCalls += 1; return challengeResult('COMPLETED'); }
  });
  const router = createWritePathRouter({
    readExecutor: Object.freeze({ execute: async () => Object.freeze({ outcome: 'succeeded' as const }) }),
    writeExecutor: humanWrite,
    policy: { allowWrites: true }
  });
  const out = await router.execute(writeRequest());
  assert.equal(out.outcome, 'succeeded');
  assert.equal(challengeCalls, 1);
});

test('an unresolved write outcome flows back as unknown (no fabricated success)', async () => {
  const humanWrite = createHumanGatedExecutor({
    allowWrites: true,
    argvProvider: () => ['publish'],
    challenge: { enabled: true },
    preWriteCheck: () => ({ ok: true }),
    runChallenge: async () => challengeResult('BROWSER_DISPATCHED')
  });
  const router = createWritePathRouter({
    readExecutor: Object.freeze({ execute: async () => Object.freeze({ outcome: 'succeeded' as const }) }),
    writeExecutor: humanWrite,
    policy: { allowWrites: true }
  });
  const out = await router.execute(writeRequest());
  assert.equal(out.outcome, 'unknown');
  assert.equal(out.digest, undefined);
});

test('CLI wires the write path only behind the gate, with an approval-sourced argv provider', () => {
  const cli = readFileSync(CLI, 'utf8');
  const gate = cli.indexOf(`process.env[BATCH_WRITE_ENV] === '1'`);
  const router = cli.indexOf('createWritePathRouter(');
  const blockStart = cli.indexOf('const policy = writePathPolicyFromEnv(process.env);', gate);
  const human = cli.indexOf('createHumanGatedExecutor({', blockStart);
  assert.ok(gate >= 0, 'batch-write gate present');
  assert.ok(router > gate, 'router created only inside the gate');
  assert.ok(blockStart > gate, 'argv provider is built only inside the gate');
  assert.ok(human > gate, 'human-gated executor created only inside the gate');
  const humanBlock = cli.slice(blockStart, cli.indexOf('});', human) + 3)
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('//') && !line.trimStart().startsWith('*'))
    .join('\n');
  assert.match(humanBlock, /argvProvider/, 'CLI wires an argv provider');
  assert.match(humanBlock, /createStageApprovePreWriteCheck\(\)/, 'CLI wires the mandatory fail-closed Stage preflight');
  assert.match(humanBlock, /createApprovedArgvProvider\(writeApprovalFromEnv\(process\.env\)\)/, 'provider comes only from the explicit approval env');
  assert.match(cli, /writePathPolicyFromEnv\(process\.env\)/, 'dual gate is applied');
});

test('approval document binds exact argv to operation/catalog/package (hermetic)', async () => {
  const { parseWriteApproval, createApprovedArgvProvider } = await import('../../src/write-argv-approval.js');
  const doc = parseWriteApproval(JSON.stringify({
    version: 1,
    writes: {
      'op-1': { catalogId: 'npm-publish', package: '@fixture/core', argv: ['publish', '--provenance'] }
    }
  }));
  assert.ok(doc !== undefined, 'valid document parses');
  const provider = createApprovedArgvProvider(doc);
  assert.ok(provider !== undefined);
  // exact match -> approved argv
  assert.deepEqual(provider!(writeRequest()), ['publish', '--provenance']);
  // wrong operation -> blocked
  assert.equal(provider!(writeRequest({ operationId: 'op-2' })), undefined);
  // wrong catalog -> blocked
  assert.equal(provider!(writeRequest({ catalogId: 'npm-unpublish' })), undefined);
  // wrong package -> blocked
  assert.equal(provider!(writeRequest({ packageName: '@fixture/other' })), undefined);
});

test('malformed / secret-bearing approval documents are rejected fail-closed', async () => {
  const { parseWriteApproval } = await import('../../src/write-argv-approval.js');
  assert.equal(parseWriteApproval(undefined), undefined);
  assert.equal(parseWriteApproval('not json'), undefined);
  assert.equal(parseWriteApproval(JSON.stringify({ version: 2, writes: {} })), undefined);
  assert.equal(parseWriteApproval(JSON.stringify({
    version: 1,
    writes: { 'op-1': { catalogId: 'npm-publish', argv: ['publish', '--token', 'ghp_abcdefghijklmnopqrstuvwxyz'] } }
  })), undefined, 'secret flag in argv is rejected');
  assert.equal(parseWriteApproval(JSON.stringify({
    version: 1,
    writes: { 'op-1': { catalogId: 'npm-publish', argv: ['publish\nrm -rf /'] } }
  })), undefined, 'newline in argv is rejected');
});
