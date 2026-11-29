// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRealNpmPtyRunner } from '../../src/npm-pty-runner.js';
import type { NpmProcessOptions } from '../../src/npm-exec.js';
import { createStrictPtyWorker } from '../fakes/strict-pty-worker.js';

function options(overrides: Partial<NpmProcessOptions> = {}): NpmProcessOptions {
  return {
    globalConfigAccess: 'none',
    configMutation: 'forbidden',
    manualOnly: false,
    brokerAutomation: {
      challengeInspection: false,
      providerSelection: false,
      authAutomation: false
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

const PARENT_ENV = { PATH: '/usr/bin', SystemRoot: 'C:\\Windows', HOME: '/home/dev' };

test('real PTY runner spawns npm with argv array and populated env, no shell', () => {
  const probe = createStrictPtyWorker({ output: 'npm 11.19.1\n', exitCode: 0 });
  const runner = createRealNpmPtyRunner({
    workerFactory: probe.factory,
    npmPath: 'C:\\Program Files\\nodejs\\npm.cmd',
    parentEnv: PARENT_ENV
  });
  const result = runner(['--version'], { PATH: '/usr/bin', HOME: '/home/dev' }, options());

  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, 'npm 11.19.1\n');
  assert.equal(result.stderr, '');
  assert.equal(probe.calls.length, 1);
  const call = probe.calls[0];
  assert.ok(call);
  assert.equal(call.npmPath, 'C:\\Program Files\\nodejs\\npm.cmd');
  assert.deepEqual(call.args, ['--version']);
  // Env is populated (caller allowlist + minimal parent fallback), never empty.
  assert.ok(Object.keys(call.env).length > 0);
  assert.equal(call.env.PATH, '/usr/bin');
});

test('real PTY runner strips ANSI/OSC sequences from stdout', () => {
  const probe = createStrictPtyWorker({
    output: '\x1b[?9001h\x1b[2J\x1b[m\x1b[Hnpm 11.19.1\x1b]0;title\x07\n',
    exitCode: 0
  });
  const runner = createRealNpmPtyRunner({
    workerFactory: probe.factory,
    npmPath: 'npm',
    parentEnv: PARENT_ENV
  });
  const result = runner(['--version'], { PATH: '/usr/bin' }, options());

  assert.equal(result.exitCode, 0);
  assert.ok(result.stdout);
  assert.equal(result.stdout?.includes('\x1b'), false, 'ANSI escape sequences must be stripped');
  assert.equal(result.stdout?.includes('\x07'), false, 'OSC terminator must be stripped');
  assert.ok(result.stdout?.includes('npm 11.19.1'));
});

test('real PTY runner preserves child exit code', () => {
  const probe = createStrictPtyWorker({ output: 'error text', exitCode: 7 });
  const runner = createRealNpmPtyRunner({
    workerFactory: probe.factory,
    npmPath: 'npm',
    parentEnv: PARENT_ENV
  });
  const result = runner(['whoami'], { PATH: '/usr/bin' }, options());
  assert.equal(result.exitCode, 7);
});

test('real PTY runner injects minimal env when caller env is empty', () => {
  const probe = createStrictPtyWorker({ output: 'ok', exitCode: 0 });
  const runner = createRealNpmPtyRunner({
    workerFactory: probe.factory,
    npmPath: 'npm',
    parentEnv: PARENT_ENV
  });
  runner(['--version'], {}, options());
  const call = probe.calls[0];
  assert.ok(call);
  assert.ok(Object.keys(call.env).length > 0, 'empty env must be replaced with minimal parent env');
  assert.equal(call.env.PATH, '/usr/bin');
});
