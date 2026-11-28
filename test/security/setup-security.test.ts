// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { routeCommand, type RouteContext } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';

const VALID_CONFIG = {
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
};

const SENTINELS = [
  'sk-testsecret0123456789',
  'ghp_testsecret0123456789',
  'AKIAIOSFODNN7EXAMPLE',
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature'
];

function contextFor(configText: string, writes: Array<{ path: string; text: string }>, calls: string[]): RouteContext {
  const record = (label: string): never => {
    calls.push(label);
    throw new Error(`unexpected external call: ${label}`);
  };
  return {
    configText,
    configPath: '/tmp/setup-security/config.json',
    configWrite: (path, text) => { writes.push({ path, text }); },
    spawn: (...args: unknown[]) => record(`spawn:${JSON.stringify(args)}`),
    registry: {
      publish: (...args: unknown[]) => record(`registry.publish:${JSON.stringify(args)}`),
      write: (...args: unknown[]) => record(`registry.write:${JSON.stringify(args)}`)
    }
  };
}

test('setup rejects secret-bearing values with a redacted policy block and zero write', () => {
  for (const sentinel of SENTINELS) {
    const writes: Array<{ path: string; text: string }> = [];
    const calls: string[] = [];
    const configText = JSON.stringify({ ...VALID_CONFIG, entryReference: sentinel });
    const result = routeCommand(['setup', configText], contextFor(configText, writes, calls));

    assert.equal(result.exitCode, EXIT_CODES.policyBlock, sentinel);
    assert.match(result.stderr, /\[REDACTED\]/);
    assert.ok(!(result.stdout + result.stderr).includes(sentinel));
    assert.deepEqual(writes, []);
    assert.deepEqual(calls, []);
  }
});

test('setup rejects secret-bearing keys before writing and never echoes the value', () => {
  const sentinel = 'github_pat_abcdefghijklmnopqrstuvwxyz';
  const writes: Array<{ path: string; text: string }> = [];
  const calls: string[] = [];
  const configText = JSON.stringify({ ...VALID_CONFIG, accessToken: sentinel });
  const result = routeCommand(['setup', configText], contextFor(configText, writes, calls));

  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.match(result.stderr, /\[REDACTED\]/);
  assert.ok(!(result.stdout + result.stderr).includes(sentinel));
  assert.deepEqual(writes, []);
  assert.deepEqual(calls, []);
});

test('setup redacts non-pattern plaintext secret values and never echoes them', () => {
  const fixtures: Array<Record<string, string>> = [
    { password: 'S3cretPlain!' },
    { accessToken: 'hunter2-plainvalue' }
  ];
  for (const extra of fixtures) {
    const plaintext = Object.values(extra)[0] as string;
    const writes: Array<{ path: string; text: string }> = [];
    const calls: string[] = [];
    const configText = JSON.stringify({ ...VALID_CONFIG, ...extra });
    const result = routeCommand(['setup', configText], contextFor(configText, writes, calls));

    assert.equal(result.exitCode, EXIT_CODES.policyBlock, plaintext);
    assert.match(result.stderr, /\[REDACTED\]/);
    assert.ok(!(result.stdout + result.stderr).includes(plaintext), plaintext);
    assert.deepEqual(writes, [], plaintext);
    assert.deepEqual(calls, [], plaintext);
  }
});
