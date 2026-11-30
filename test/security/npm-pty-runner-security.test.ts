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

const PARENT_ENV = { PATH: '/usr/bin', SystemRoot: 'C:\\Windows' };

test('secret-bearing argv is rejected before any PTY worker is created', () => {
  const probe = createStrictPtyWorker({ output: 'ok', exitCode: 0 });
  const runner = createRealNpmPtyRunner({
    workerFactory: probe.factory,
    npmPath: 'npm',
    parentEnv: PARENT_ENV
  });
  const result = runner(['publish', '--token', 'ghp_abcdefghijklmnop'], { PATH: '/usr/bin' }, options());
  assert.equal(result.exitCode, 3); // policyBlock
  assert.equal(probe.calls.length, 0, 'no worker/PTY may be created');
  const rendered = JSON.stringify(result);
  assert.equal(rendered.includes('ghp_abcdefghijklmnop'), false, 'secret must not leak');
  assert.ok(rendered.includes('[REDACTED]') || (result.stderr ?? '').includes('[REDACTED]'));
});

test('secret-bearing env is rejected before any PTY worker is created', () => {
  const probe = createStrictPtyWorker({ output: 'ok', exitCode: 0 });
  const runner = createRealNpmPtyRunner({
    workerFactory: probe.factory,
    npmPath: 'npm',
    parentEnv: PARENT_ENV
  });
  const result = runner(['--version'], { PATH: '/usr/bin', NPM_TOKEN: 'secret-value' }, options());
  assert.equal(result.exitCode, 3);
  assert.equal(probe.calls.length, 0);
});

test('unsafe process options are refused with zero PTY spawn', () => {
  const probe = createStrictPtyWorker({ output: 'ok', exitCode: 0 });
  const runner = createRealNpmPtyRunner({
    workerFactory: probe.factory,
    npmPath: 'npm',
    parentEnv: PARENT_ENV
  });
  const cases: NpmProcessOptions[] = [
    options({ configMutation: 'allowed' as never }),
    options({ globalConfigAccess: 'read' as never }),
    options({ brokerAutomation: { challengeInspection: true, providerSelection: false, authAutomation: false } }),
    options({ launcher: { kind: 'shell', verified: true, note: 'bad' } as never })
  ];
  for (const unsafe of cases) {
    const result = runner(['--version'], { PATH: '/usr/bin' }, unsafe);
    assert.equal(result.exitCode, 3, `unsafe option must be refused: ${JSON.stringify(unsafe)}`);
  }
  assert.equal(probe.calls.length, 0, 'no worker/PTY may be created for unsafe options');
});

test('native spawn error is mapped to operational failure with redacted text', () => {
  const probe = createStrictPtyWorker({
    spawnError: 'Cannot create process, error code: 87 at C:\\secret\\path'
  });
  const runner = createRealNpmPtyRunner({
    workerFactory: probe.factory,
    npmPath: 'npm',
    parentEnv: PARENT_ENV
  });
  const result = runner(['--version'], { PATH: '/usr/bin' }, options());
  assert.equal(result.exitCode, 1); // operationalFailure
  const rendered = JSON.stringify(result);
  assert.equal(rendered.includes('C:\\secret\\path'), false, 'native error path must not leak raw');
});

test('secret-shaped value in PTY output is redacted', () => {
  const probe = createStrictPtyWorker({
    output: 'token sk-abc123XYZ appears here',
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
  assert.equal(result.stdout?.includes('sk-abc123XYZ'), false);
  assert.ok(result.stdout?.includes('[REDACTED]'));
});
