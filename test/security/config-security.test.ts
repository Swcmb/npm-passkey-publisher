// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { validateCapability } from '../../src/capability.js';
import { routeCommand } from '../../src/commands.js';
import { validateConfigText } from '../../src/config.js';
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

const SENTINELS = {
  openai: 'sk-testsecret0123456789',
  github: 'ghp_testsecret0123456789',
  google: 'AIzaSyD-testsecret0123456789',
  aws: 'AKIAIOSFODNN7EXAMPLE',
  slack: 'xoxb-123456789012-abcdefghijklmnopqrstuvwxyz',
  jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature'
};

function assertNoSentinels(sinks: readonly string[]): void {
  const output = sinks.join('\n');
  for (const sentinel of Object.values(SENTINELS)) {
    assert.ok(!output.includes(sentinel), `sentinel reached a sink: ${sentinel}`);
  }
}

test('secret-bearing config values are policy blocks and never reach RouteResult sinks', () => {
  for (const [field, sentinel] of Object.entries(SENTINELS)) {
    const result = routeCommand(['config', 'validate'], {
      configText: JSON.stringify({ ...VALID_CONFIG, entryReference: sentinel })
    });
    assert.equal(result.exitCode, EXIT_CODES.policyBlock, field);
    assert.match(result.stderr, /field=entryReference/);
    assert.match(result.stderr, /\[REDACTED\]/);
    assertNoSentinels([result.stdout, result.stderr]);
  }
});

test('secret-bearing config keys are rejected without exposing their values', () => {
  for (const [key, sentinel] of Object.entries(SENTINELS)) {
    const result = validateConfigText(JSON.stringify({
      ...VALID_CONFIG,
      [`${key}_token`]: sentinel
    }), () => undefined);
    assert.equal(result.ok, false, key);
    if (!result.ok) {
      assert.equal(result.exitCode, EXIT_CODES.policyBlock);
      assert.match(result.error, new RegExp(`field=${key}_token\\b`));
      assertNoSentinels([result.error]);
    }
  }
});

test('approval capability validation blocks expired and bound-field mismatches', () => {
  const request = {
    manifestHash: 'sha256:manifest-1',
    operation: 'publish:stage',
    candidateArtifactDigest: 'sha256:artifact-1',
    now: new Date('2026-01-01T00:00:00.000Z')
  };
  const valid = validateCapability({
    manifestHash: 'sha256:manifest-1',
    operations: ['publish:stage'],
    candidateArtifactDigest: 'sha256:artifact-1',
    expiresAt: '2099-01-01T00:00:00.000Z'
  }, request);
  assert.deepEqual(valid, { ok: true });

  const rejected = [
    validateCapability(undefined, request),
    validateCapability({
      manifestHash: 'sha256:manifest-1',
      operations: ['publish:stage'],
      candidateArtifactDigest: 'sha256:artifact-1',
      expiresAt: '2025-01-01T00:00:00.000Z'
    }, request),
    validateCapability({
      manifestHash: 'sha256:other-manifest',
      operations: ['publish:stage'],
      candidateArtifactDigest: 'sha256:artifact-1',
      expiresAt: '2099-01-01T00:00:00.000Z'
    }, request),
    validateCapability({
      manifestHash: 'sha256:manifest-1',
      operations: ['publish:stage'],
      candidateArtifactDigest: 'sha256:other-artifact',
      expiresAt: '2099-01-01T00:00:00.000Z'
    }, request),
    validateCapability({
      manifestHash: SENTINELS.github,
      operations: ['publish:stage'],
      candidateArtifactDigest: 'sha256:artifact-1',
      expiresAt: '2099-01-01T00:00:00.000Z'
    }, request)
  ];
  for (const result of rejected) {
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.exitCode, EXIT_CODES.policyBlock);
      assertNoSentinels([result.error]);
    }
  }
});

test('invalid config validation calls no child processes and performs no remote writes', () => {
  const spies = {
    childProcessesStarted: 0,
    browserLaunchesStarted: 0,
    credentialAccesses: 0,
    remoteWrites: 0
  };
  const result = routeCommand(['config', 'validate'], {
    ...spies,
    configText: '{'
  });
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.deepEqual({
    childProcessesStarted: spies.childProcessesStarted,
    browserLaunchesStarted: spies.browserLaunchesStarted,
    credentialAccesses: spies.credentialAccesses,
    remoteWrites: spies.remoteWrites
  }, { childProcessesStarted: 0, browserLaunchesStarted: 0, credentialAccesses: 0, remoteWrites: 0 });
});
