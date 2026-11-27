// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { validateCapability } from '../../src/capability.js';
import {
  type RouteContext,
  routeCommand
} from '../../src/commands.js';
import {
  effectiveConfigPath,
  validateConfigText
} from '../../src/config.js';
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

interface ExternalFakes {
  calls: string[];
  spawn: (...args: unknown[]) => never;
  registry: {
    publish: (...args: unknown[]) => never;
    write: (...args: unknown[]) => never;
  };
}

function createFakes(): ExternalFakes {
  const calls: string[] = [];
  const record = (label: string): never => {
    calls.push(label);
    throw new Error(`unexpected external call: ${label}`);
  };
  return {
    calls,
    spawn: (...args: unknown[]) => record(`spawn:${JSON.stringify(args)}`),
    registry: {
      publish: (...args: unknown[]) => record(`registry.publish:${JSON.stringify(args)}`),
      write: (...args: unknown[]) => record(`registry.write:${JSON.stringify(args)}`)
    }
  };
}

function assertNoExternalCalls(fakes: ExternalFakes): void {
  assert.deepEqual(fakes.calls, []);
}

function assertNoSentinels(sinks: readonly string[]): void {
  const output = sinks.join('\n');
  for (const sentinel of Object.values(SENTINELS)) {
    assert.ok(!output.includes(sentinel), `sentinel reached a sink: ${sentinel}`);
  }
}

function routeWithFakes(fakes: ExternalFakes, configText: string): ReturnType<typeof routeCommand> {
  return routeCommand(['config', 'validate'], {
    configText,
    spawn: fakes.spawn,
    registry: fakes.registry
  } satisfies RouteContext);
}

const INVALID_CONFIG_FIXTURES = [
  '{',
  '{"schemaVersion":2}',
  JSON.stringify({ ...VALID_CONFIG, schemaVersion: 99 }),
  JSON.stringify({ ...VALID_CONFIG, registryUrl: 'ftp://registry.example.invalid' }),
  JSON.stringify({ ...VALID_CONFIG, keepassCliPath: 'keepassxc-cli' }),
  JSON.stringify({ ...VALID_CONFIG, databasePath: 'passwords.kdbx' }),
  JSON.stringify({ ...VALID_CONFIG, browserEngine: 'safari' }),
  JSON.stringify({ ...VALID_CONFIG, publishMode: 'direct', trustPermission: 'publish' }),
  JSON.stringify({ ...VALID_CONFIG, writeConcurrency: 2 }),
  JSON.stringify({ ...VALID_CONFIG, token: SENTINELS.github }),
  JSON.stringify({ ...VALID_CONFIG, schemaVersion: 2, entryReference: SENTINELS.github }),
  JSON.stringify({ ...VALID_CONFIG, unexpectedField: SENTINELS.aws })
];

test('all invalid config fixtures reject without calling spawn or fake Registry', () => {
  for (const configText of INVALID_CONFIG_FIXTURES) {
    const fakes = createFakes();
    const result = routeWithFakes(fakes, configText);
    assert.notEqual(result.exitCode, EXIT_CODES.success, configText);
    assertNoExternalCalls(fakes);
    assertNoSentinels([result.stdout, result.stderr]);
  }
});

test('secret-bearing config values are policy blocks and never reach RouteResult sinks', () => {
  for (const [field, sentinel] of Object.entries(SENTINELS)) {
    const fakes = createFakes();
    const result = routeWithFakes(fakes, JSON.stringify({ ...VALID_CONFIG, entryReference: sentinel }));
    assert.equal(result.exitCode, EXIT_CODES.policyBlock, field);
    assert.match(result.stderr, /\[REDACTED\]/);
    assertNoExternalCalls(fakes);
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
      assertNoSentinels([result.error]);
    }
  }
});

const CAPABILITY_FIXTURES: ReadonlyArray<[string, unknown]> = [
  ['missing', undefined],
  ['expired', {
    manifestHash: 'sha256:manifest-1',
    operations: ['publish:stage'],
    candidateArtifactDigest: 'sha256:artifact-1',
    expiresAt: '2025-01-01T00:00:00.000Z'
  }],
  ['manifestHash-mismatch', {
    manifestHash: 'sha256:other-manifest',
    operations: ['publish:stage'],
    candidateArtifactDigest: 'sha256:artifact-1',
    expiresAt: '2099-01-01T00:00:00.000Z'
  }],
  ['operation-mismatch', {
    manifestHash: 'sha256:manifest-1',
    operations: ['publish:direct'],
    candidateArtifactDigest: 'sha256:artifact-1',
    expiresAt: '2099-01-01T00:00:00.000Z'
  }],
  ['candidateArtifactDigest-mismatch', {
    manifestHash: 'sha256:manifest-1',
    operations: ['publish:stage'],
    candidateArtifactDigest: 'sha256:other-artifact',
    expiresAt: '2099-01-01T00:00:00.000Z'
  }],
  ['secret-binding', {
    manifestHash: SENTINELS.github,
    operations: ['publish:stage'],
    candidateArtifactDigest: 'sha256:artifact-1',
    expiresAt: '2099-01-01T00:00:00.000Z'
  }]
];

test('all capability mismatch fixtures reject without calling spawn or fake Registry', () => {
  for (const [label, capability] of CAPABILITY_FIXTURES) {
    const fakes = createFakes();
    const result = validateCapability(capability, {
      manifestHash: 'sha256:manifest-1',
      operation: 'publish:stage',
      candidateArtifactDigest: 'sha256:artifact-1',
      now: new Date('2026-01-01T00:00:00.000Z'),
      spawn: fakes.spawn,
      registry: fakes.registry
    });
    assert.equal(result.ok, false, label);
    if (!result.ok) {
      assert.equal(result.exitCode, EXIT_CODES.policyBlock);
      assertNoSentinels([result.error]);
    }
    assertNoExternalCalls(fakes);
  }
});

test('matching sentinel bindings in capability and request are rejected', () => {
  const sentinel = SENTINELS.github;
  const fakes = createFakes();
  const result = validateCapability({
    manifestHash: sentinel,
    operations: ['publish:stage'],
    candidateArtifactDigest: sentinel,
    expiresAt: '2099-01-01T00:00:00.000Z'
  }, {
    manifestHash: sentinel,
    operation: 'publish:stage',
    candidateArtifactDigest: sentinel,
    now: new Date('2026-01-01T00:00:00.000Z'),
    spawn: fakes.spawn,
    registry: fakes.registry
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assertNoExternalCalls(fakes);
  assertNoSentinels([result.ok ? '' : result.error]);
});

test('config validate uses the effective default path and reports it without leaking sentinels', () => {
  const path = effectiveConfigPath();
  assert.match(path, /[\\/]npm-passkey-publisher[\\/]config\.json$/);

  const fakes = createFakes();
  let readPath = '';
  const result = routeCommand(['config', 'validate'], {
    configRead: (target) => {
      readPath = target;
      return undefined;
    },
    spawn: fakes.spawn,
    registry: fakes.registry
  });
  assert.equal(readPath, path);
  assert.match(result.stderr, /CONFIG NOT FOUND/);
  assert.match(result.stderr, /npm-passkey-publisher[\\/]config\.json/);
  assertNoSentinels([result.stderr]);
  assertNoExternalCalls(fakes);
});
