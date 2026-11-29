// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createNpmOtpInjectionRunner,
  OTP_SAB_LAYOUT
} from '../../src/npm-otp-injection.js';
import type { NpmProcessOptions } from '../../src/npm-exec.js';
import type { OtpCodeSource } from '../../src/npm-otp-injection.js';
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

function countingSource(code = CODE): { source: OtpCodeSource; reads: () => number } {
  let reads = 0;
  return {
    source: {
      readCode() {
        reads += 1;
        return { ok: true, code };
      }
    },
    reads: () => reads
  };
}

test('runner detects OTP prompt, reads source once on main thread, injects code to stdin', async () => {
  const probe = createStrictOtpWorker({ promptText: PROMPT, exitCode: 0 });
  const { source, reads } = countingSource();
  const runner = createNpmOtpInjectionRunner({
    workerFactory: probe.factory,
    npmPath: 'C:\\Program Files\\nodejs\\npm.cmd',
    parentEnv: PARENT_ENV,
    detectOtpPrompt: (s) => s.toLowerCase().includes('one-time password'),
    timeoutMs: 2000
  });

  const result = runner({
    args: ['publish'],
    env: { PATH: '/usr/bin', HOME: '/home/dev' },
    options: options(),
    source
  });
  await flushWorkerMessages();

  assert.equal(result.exitCode, 0);
  assert.equal(typeof result.stdout, 'string');
  assert.equal(result.stderr, '');
  assert.equal(reads(), 1, 'source must be read exactly once on the main thread');
  assert.deepEqual(probe.calls.length, 1);
  const call = probe.calls[0];
  assert.ok(call);
  assert.equal(call.npmPath, 'C:\\Program Files\\nodejs\\npm.cmd');
  assert.deepEqual(call.args, ['publish'], 'npm args passed as an argv array, no shell');
  assert.ok(Object.keys(call.env).length > 0, 'child env populated, never empty');
  assert.deepEqual(probe.writes, [`${CODE}\r`], 'term.write(code + CR) captured');
});

test('worker publishes raw output + META_LEN before setting META_OTP_SEEN', async () => {
  const probe = createStrictOtpWorker({
    output: '\x1b[2J',
    promptText: PROMPT,
    exitCode: 0
  });
  const { source } = countingSource();
  const runner = createNpmOtpInjectionRunner({
    workerFactory: probe.factory,
    npmPath: 'npm',
    parentEnv: PARENT_ENV,
    detectOtpPrompt: (s) => s.toLowerCase().includes('one-time password'),
    timeoutMs: 2000
  });

  runner({
    args: ['publish'],
    env: { PATH: '/usr/bin' },
    options: options(),
    source
  });
  await flushWorkerMessages();

  // The contract test proves the main thread could read the prompt: the
  // detector saw it and injection occurred (writes captured).
  assert.deepEqual(probe.writes, [`${CODE}\r`]);
  assert.equal(OTP_SAB_LAYOUT.meta.META_LEN, 2, 'META_LEN index is shared and stable');
});

test('strict fake worker uses the exported layout for SAB offsets', async () => {
  const probe = createStrictOtpWorker({ promptText: PROMPT, exitCode: 0 });
  const { source } = countingSource();
  const runner = createNpmOtpInjectionRunner({
    workerFactory: probe.factory,
    npmPath: 'npm',
    parentEnv: PARENT_ENV,
    detectOtpPrompt: (s) => s.toLowerCase().includes('one-time password'),
    timeoutMs: 2000
  });

  runner({
    args: ['publish'],
    env: { PATH: '/usr/bin' },
    options: options(),
    source
  });
  await flushWorkerMessages();

  // If offsets drifted between module and worker, no injection would occur.
  assert.ok(probe.readCodeArea().byteLength === OTP_SAB_LAYOUT.codeBytes);
  assert.deepEqual(probe.writes, [`${CODE}\r`]);
});
