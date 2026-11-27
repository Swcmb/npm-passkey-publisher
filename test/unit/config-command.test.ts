// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { routeCommand } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';

test('setup remains read-only and reports planned local config write', () => {
  const result = routeCommand(['setup']);
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.match(result.stdout, /UNSUPPORTED: setup is planned but not implemented/);
});

test('config validate accepts a valid injected config without side effects', () => {
  const result = routeCommand(['config', 'validate'], {
    configText: JSON.stringify({
      schemaVersion: 1,
      registryUrl: 'https://registry.npmjs.org/',
      keepassCliPath: '/usr/bin/keepassxc-cli',
      databasePath: '/home/dev/passwords.kdbx',
      entryReference: 'npm/publisher',
      browserEngine: 'chromium',
      profilePolicy: 'isolated',
      providerPreference: 'passkey',
      publishMode: 'stage',
      trustPermission: 'stage-only',
      writeConcurrency: 1
    })
  });
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /CONFIG VALID/);
  assert.equal(result.stderr, '');
});

test('config validate rejects malformed injected config with usage error', () => {
  const result = routeCommand(['config', 'validate'], { configText: '{' });
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.match(result.stderr, /CONFIG INVALID/);
  assert.match(result.stderr, /field=config/);
  assert.equal(result.stdout, '');
});

test('config validate rejects secret-bearing config as a redacted policy block', () => {
  const sentinel = 'github_pat_abcdefghijklmnopqrstuvwxyz';
  const result = routeCommand(['config', 'validate'], {
    configText: JSON.stringify({
      schemaVersion: 1,
      registryUrl: 'https://registry.npmjs.org/',
      keepassCliPath: '/usr/bin/keepassxc-cli',
      databasePath: '/home/dev/passwords.kdbx',
      entryReference: 'npm/publisher',
      browserEngine: 'chromium',
      profilePolicy: 'isolated',
      providerPreference: 'passkey',
      publishMode: 'stage',
      trustPermission: 'stage-only',
      writeConcurrency: 1,
      token: sentinel
    })
  });
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.match(result.stderr, /CONFIG REJECTED/);
  assert.ok(!(result.stdout + result.stderr).includes(sentinel));
  assert.match(result.stderr, /\[REDACTED\]/);
});

test('config validate reports missing config as a usage error', () => {
  const result = routeCommand(['config', 'validate'], { configText: undefined });
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.match(result.stderr, /CONFIG NOT FOUND/);
});
