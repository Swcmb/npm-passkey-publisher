// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Real local PTY integration test. GRACEFUL SKIP by default: it creates a real
 * node-pty child inside a Worker and blocks the main thread via Atomics.wait.
 * Opt in with NPM_PASSKEY_REAL_PTY_INTEGRATION=1. No Registry call, no npm
 * config write, no provider automation — runs `npm --version` only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { createRealNpmPtyRunner } from '../../src/npm-pty-runner.js';
import type { NpmProcessOptions } from '../../src/npm-exec.js';

const optIn = process.env.NPM_PASSKEY_REAL_PTY_INTEGRATION === '1';
const nodePtyPresent = existsSync(new URL('../../node_modules/node-pty/package.json', import.meta.url));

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
    launcher: { kind: 'pty-stub', verified: false, note: 'integration' },
    providerScope: {
      provider: 'none',
      challengeId: undefined,
      scopeToken: 'integration-scope',
      disposed: false
    }
  };
}

test('real PTY launches installed npm CLI with TTY and returns its version', { skip: !optIn || !nodePtyPresent }, () => {
  const runner = createRealNpmPtyRunner({ timeoutMs: 15_000 });
  const result = runner(
    ['--version'],
    { PATH: process.env.PATH ?? '' },
    options()
  );

  assert.equal(result.exitCode, 0, `expected npm --version success, got ${result.exitCode}: ${result.stderr ?? ''}`);
  assert.ok(result.stdout);
  assert.match(result.stdout as string, /^\d+\.\d+\.\d+/, 'stdout should be a semantic version after ANSI stripping');
  assert.equal((result.stdout as string).includes('\x1b'), false, 'no ANSI escapes should remain');
  assert.equal(result.stderr, '');
});
