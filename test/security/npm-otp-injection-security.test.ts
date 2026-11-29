// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createNpmOtpInjectionRunner,
  OTP_SAB_LAYOUT
} from '../../src/npm-otp-injection.js';
import type { NpmProcessOptions } from '../../src/npm-exec.js';
import type { OtpCodeSource } from '../../src/npm-otp-injection.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { createStrictOtpWorker, flushWorkerMessages } from '../fakes/strict-otp-worker.js';

const PARENT_ENV = { PATH: '/usr/bin', SystemRoot: 'C:\\Windows', HOME: '/home/dev' };
const PROMPT = 'One-time password: ';
const CODE = '483912';

function options(overrides: Partial<NpmProcessOptions> = {}): NpmProcessOptions {
  return {
    globalConfigAccess: 'none',
    configMutation: 'forbidden',
    manualOnly: false,
    brokerAutomation: {
      challengeInspection: true,
      providerSelection: false,
      authAutomation: true
    },
    launcher: { kind: 'pty-stub', verified: false, note: 'test' },
    providerScope: {
      provider: 'none',
      challengeId: undefined,
      scopeToken: 'test-scope',
      disposed: false
    },
    ...overrides
  };
}

function countingSource(result: { ok: boolean; code?: string; reason?: string }): {
  source: OtpCodeSource;
  reads: () => number;
} {
  let reads = 0;
  return {
    source: {
      readCode() {
        reads += 1;
        return result;
      }
    },
    reads: () => reads
  };
}

function runnerFor(factory: ReturnType<typeof createStrictOtpWorker>['factory'], detect = (s: string) => s.toLowerCase().includes('one-time password')) {
  return createNpmOtpInjectionRunner({
    workerFactory: factory,
    npmPath: 'npm',
    parentEnv: PARENT_ENV,
    detectOtpPrompt: detect,
    timeoutMs: 250,
    pollSliceMs: 10
  });
}

test('opt-in absent -> policyBlock with zero worker and zero provider calls', async () => {
  const probe = createStrictOtpWorker({ promptText: PROMPT, exitCode: 0 });
  const { source, reads } = countingSource({ ok: true, code: CODE });
  const runner = runnerFor(probe.factory);

  const result = runner({
    args: ['publish'],
    env: { PATH: '/usr/bin' },
    options: options({
      brokerAutomation: {
        challengeInspection: false,
        providerSelection: false,
        authAutomation: false
      }
    }),
    source
  });
  await flushWorkerMessages();

  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(reads(), 0);
  assert.equal(probe.calls.length, 0, 'no worker created');
  assert.deepEqual(probe.writes, []);
});

test('providerSelection must stay false even when other opt-ins are true', async () => {
  const probe = createStrictOtpWorker({ promptText: PROMPT, exitCode: 0 });
  const { source, reads } = countingSource({ ok: true, code: CODE });
  const runner = runnerFor(probe.factory);

  const result = runner({
    args: ['publish'],
    env: { PATH: '/usr/bin' },
    options: options({
      brokerAutomation: {
        challengeInspection: true,
        providerSelection: true,
        authAutomation: true
      }
    }),
    source
  });
  await flushWorkerMessages();

  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(reads(), 0);
  assert.equal(probe.calls.length, 0);
});

test('source failure -> no stdin write, no retry, code never leaks into result', async () => {
  const probe = createStrictOtpWorker({ promptText: PROMPT, exitCode: 0 });
  const secretReason = `broker rejected code ${CODE} for account`;
  const { source, reads } = countingSource({ ok: false, reason: secretReason });
  const runner = runnerFor(probe.factory);

  const result = runner({
    args: ['publish'],
    env: { PATH: '/usr/bin' },
    options: options(),
    source
  });
  await flushWorkerMessages();

  assert.equal(reads(), 1, 'source read once, never retried');
  assert.deepEqual(probe.writes, [], 'no code written when source fails');
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(CODE), false, 'failed code/reason must not appear in result');
});

test('echoed code is scrubbed from stdout; code never in argv/env/writes result', async () => {
  const probe = createStrictOtpWorker({ promptText: PROMPT, echoCode: true, exitCode: 0 });
  const { source } = countingSource({ ok: true, code: CODE });
  const runner = runnerFor(probe.factory);

  const result = runner({
    args: ['publish'],
    env: { PATH: '/usr/bin' },
    options: options(),
    source
  });
  await flushWorkerMessages();

  assert.deepEqual(probe.writes, [`${CODE}\r`], 'code was injected into stdin');
  assert.equal(result.stdout?.includes(CODE), false, 'echoed code scrubbed from stdout');
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(CODE), false);
  const call = probe.calls[0];
  assert.ok(call);
  assert.equal(JSON.stringify(call.args).includes(CODE), false);
  assert.equal(JSON.stringify(call.env).includes(CODE), false);
});

test('one-shot injection: repeated prompts in one child never trigger a second read', async () => {
  const probe = createStrictOtpWorker({
    promptText: `${PROMPT}\n${PROMPT}`,
    echoCode: true,
    exitCode: 0
  });
  const { source, reads } = countingSource({ ok: true, code: CODE });
  const runner = runnerFor(probe.factory);

  runner({
    args: ['publish'],
    env: { PATH: '/usr/bin' },
    options: options(),
    source
  });
  await flushWorkerMessages();

  assert.equal(reads(), 1);
  assert.equal(probe.writes.length, 1, 'only one injection even with multiple prompts');
});

test('META_OTP_SEEN with no CODE_READY -> timeout terminates worker once, no deadlock', async () => {
  const probe = createStrictOtpWorker({ promptText: PROMPT, neverReady: true });
  const { source, reads } = countingSource({ ok: true, code: CODE });
  const runner = runnerFor(probe.factory);

  const result = runner({
    args: ['publish'],
    env: { PATH: '/usr/bin' },
    options: options(),
    source
  });
  await flushWorkerMessages();

  assert.equal(result.exitCode, EXIT_CODES.operationalFailure);
  assert.equal(reads(), 1);
  assert.equal(probe.terminateCount, 1, 'worker terminated exactly once on timeout');
});

test('code area is zeroed on DONE', async () => {
  const probe = createStrictOtpWorker({ promptText: PROMPT, echoCode: true, exitCode: 0 });
  const { source } = countingSource({ ok: true, code: CODE });
  const runner = runnerFor(probe.factory);

  runner({
    args: ['publish'],
    env: { PATH: '/usr/bin' },
    options: options(),
    source
  });
  await flushWorkerMessages();

  const area = probe.readCodeArea();
  assert.equal(area.byteLength, OTP_SAB_LAYOUT.codeBytes);
  assert.ok(area.every((byte) => byte === 0), 'code area zeroed on DONE');
});

test('code area is zeroed on ERROR', async () => {
  const probe = createStrictOtpWorker({ spawnError: 'npm spawn failed: native detail 123456' });
  const { source, reads } = countingSource({ ok: true, code: CODE });
  const runner = runnerFor(probe.factory);

  const result = runner({
    args: ['publish'],
    env: { PATH: '/usr/bin' },
    options: options(),
    source
  });
  await flushWorkerMessages();

  assert.equal(result.exitCode, EXIT_CODES.operationalFailure);
  assert.equal(reads(), 0, 'no source read on spawn error');
  assert.ok(probe.readCodeArea().every((byte) => byte === 0));
  assert.equal(JSON.stringify(result).includes(CODE), false);
});

test('unsafe options are rejected before worker creation', async () => {
  const probe = createStrictOtpWorker({ promptText: PROMPT });
  const { source } = countingSource({ ok: true, code: CODE });
  const runner = runnerFor(probe.factory);

  const result = runner({
    args: ['publish'],
    env: { PATH: '/usr/bin' },
    options: options({ globalConfigAccess: 'user' } as unknown as Partial<NpmProcessOptions>),
    source
  });
  await flushWorkerMessages();

  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(probe.calls.length, 0);
});

test('single gate never injects: worker-only and detector-only matches', async () => {
  // Worker regex fires (META_OTP_SEEN=1) but the main-thread detector rejects.
  const workerOnly = createStrictOtpWorker({ promptText: PROMPT, neverReady: false });
  const sourceA = countingSource({ ok: true, code: CODE });
  const runnerA = runnerFor(workerOnly.factory, () => false);
  runnerA({
    args: ['publish'],
    env: { PATH: '/usr/bin' },
    options: options(),
    source: sourceA.source
  });
  await flushWorkerMessages();
  assert.equal(sourceA.reads(), 0, 'worker-only match must not read source');
  assert.deepEqual(workerOnly.writes, [], 'worker-only match must not inject');

  // Main-thread detector would match, but worker never sets META_OTP_SEEN.
  const detectorOnly = createStrictOtpWorker({ promptText: PROMPT, emitOtpSeen: false });
  const sourceB = countingSource({ ok: true, code: CODE });
  const runnerB = runnerFor(detectorOnly.factory, () => true);
  runnerB({
    args: ['publish'],
    env: { PATH: '/usr/bin' },
    options: options(),
    source: sourceB.source
  });
  await flushWorkerMessages();
  assert.equal(sourceB.reads(), 0, 'detector-only match must not read source');
  assert.deepEqual(detectorOnly.writes, [], 'detector-only match must not inject');
});
