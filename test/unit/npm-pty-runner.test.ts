// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createRealNpmPtyRunner,
  stripAnsiSequences,
  resolveNpmPath
} from '../../src/npm-pty-runner.js';
import type { NpmProcessOptions } from '../../src/npm-exec.js';
import { createStrictPtyWorker } from '../fakes/strict-pty-worker.js';

function options(): NpmProcessOptions {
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
    }
  };
}

const PARENT_ENV = { PATH: '/usr/bin', SystemRoot: 'C:\\Windows' };

test('stripAnsiSequences removes CSI and OSC sequences', () => {
  const raw = '\x1b[?9001h\x1b[?25l\x1b[2J\x1b[m\x1b[Hhello\x1b]0;my title\x07 world';
  assert.equal(stripAnsiSequences(raw), 'hello world');
});

test('resolveNpmPath honors explicit override, then env, then platform default', () => {
  assert.equal(resolveNpmPath({ override: '/custom/npm' }, 'win32'), '/custom/npm');
  assert.equal(resolveNpmPath({ parentEnv: { NPM_PASSKEY_NPM_PATH: '/env/npm' } }, 'win32'), '/env/npm');
  assert.equal(resolveNpmPath({ parentEnv: {} }, 'win32'), 'npm.cmd');
  assert.equal(resolveNpmPath({ parentEnv: {} }, 'linux'), 'npm');
});

test('runner terminates the worker on timeout and returns operational failure', () => {
  let terminated = false;
  const probe = createStrictPtyWorker({
    output: 'never completes',
    delayMs: 500,
    onTerminate: () => { terminated = true; }
  });
  const runner = createRealNpmPtyRunner({
    workerFactory: probe.factory,
    npmPath: 'npm',
    parentEnv: PARENT_ENV,
    timeoutMs: 10
  });
  const result = runner(['--version'], { PATH: '/usr/bin' }, options());
  assert.equal(result.exitCode, 1); // operationalFailure
  assert.equal(terminated, true, 'worker must be terminated on timeout');
  assert.equal(probe.terminated, true);
});

test('module exports the expected surface', () => {
  assert.equal(typeof createRealNpmPtyRunner, 'function');
  assert.equal(typeof stripAnsiSequences, 'function');
  assert.equal(typeof resolveNpmPath, 'function');
});
