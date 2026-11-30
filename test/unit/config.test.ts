// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { serializeConfig, validateConfigText } from '../../src/config.js';
import { EXIT_CODES } from '../../src/exit-codes.js';

const VALID_CONFIG = {
  schemaVersion: 1,
  registryUrl: 'https://registry.npmjs.org/',
  keepassCliPath: 'C:\\Program Files\\KeePassXC\\keepassxc-cli.exe',
  databasePath: 'C:\\Users\\dev\\AppData\\Local\\KeePassXC\\passwords.kdbx',
  entryReference: 'npm/publisher',
  browserEngine: 'chromium',
  profilePolicy: 'isolated',
  providerPreference: 'passkey',
  publishMode: 'stage',
  trustPermission: 'stage-only',
  writeConcurrency: 1
};

function parse(text: string) {
  return validateConfigText(text, () => undefined);
}

function invalid(text: string, field: string, exitCode: number) {
  const result = parse(text);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, exitCode);
    assert.match(result.error, new RegExp(`field=${field}\\b`));
  }
  return result;
}

test('valid versioned config is accepted with effective defaults addressed', () => {
  const result = parse(JSON.stringify(VALID_CONFIG));
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.config.schemaVersion, 1);
    assert.equal(result.config.registryUrl, VALID_CONFIG.registryUrl);
    assert.equal(result.config.trustPermission, 'stage-only');
    assert.equal(result.config.writeConcurrency, 1);
    assert.equal(typeof result.effectiveConfigPath, 'string');
    assert.ok(result.effectiveConfigPath.length > 0);
  }
});

test('serializeConfig emits exactly the FR-C2 non-secret field set', () => {
  const result = parse(JSON.stringify(VALID_CONFIG));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const serialized = serializeConfig(result.config);
  assert.deepEqual(Object.keys(JSON.parse(serialized)), [
    'schemaVersion',
    'registryUrl',
    'keepassCliPath',
    'databasePath',
    'entryReference',
    'browserEngine',
    'profilePolicy',
    'providerPreference',
    'publishMode',
    'trustPermission',
    'writeConcurrency'
  ]);
  assert.ok(!serialized.includes('token'));
});

test('malformed JSON is rejected as a usage error without exposing raw input', () => {
  const result = invalid('{"schemaVersion":1,', 'config', EXIT_CODES.usageError);
  assert.doesNotMatch(result.error, /\{"schemaVersion"/);
});

test('missing schemaVersion is rejected as a usage error', () => {
  const missing = { ...VALID_CONFIG } as Partial<typeof VALID_CONFIG>;
  delete missing.schemaVersion;
  invalid(JSON.stringify(missing), 'schemaVersion', EXIT_CODES.usageError);
});

test('unknown schemaVersion is rejected as a usage error', () => {
  invalid(JSON.stringify({ ...VALID_CONFIG, schemaVersion: 2 }), 'schemaVersion', EXIT_CODES.usageError);
});

test('invalid registry URL is rejected as a usage error', () => {
  invalid(JSON.stringify({ ...VALID_CONFIG, registryUrl: 'ftp://registry.example.invalid' }), 'registryUrl', EXIT_CODES.usageError);
});

test('non-absolute KeePassXC CLI path is rejected as a usage error', () => {
  invalid(JSON.stringify({ ...VALID_CONFIG, keepassCliPath: 'keepassxc-cli' }), 'keepassCliPath', EXIT_CODES.usageError);
});

test('non-absolute database path is rejected as a usage error', () => {
  invalid(JSON.stringify({ ...VALID_CONFIG, databasePath: 'passwords.kdbx' }), 'databasePath', EXIT_CODES.usageError);
});

test('empty entry reference is rejected as a usage error', () => {
  invalid(JSON.stringify({ ...VALID_CONFIG, entryReference: '   ' }), 'entryReference', EXIT_CODES.usageError);
});

test('out-of-range enum values are rejected as usage errors', () => {
  const enumCases = [
    ['browserEngine', 'safari'],
    ['profilePolicy', 'shared'],
    ['providerPreference', 'password'],
    ['publishMode', 'bootstrap'],
    ['trustPermission', 'allow-publish'],
    ['probeMode', 'remote']
  ] as const;
  for (const [field, value] of enumCases) {
    invalid(JSON.stringify({ ...VALID_CONFIG, [field]: value }), field, EXIT_CODES.usageError);
  }
});

test('direct publish mode combined with publish-capable trust is rejected as usage error', () => {
  invalid(JSON.stringify({
    ...VALID_CONFIG,
    publishMode: 'direct',
    trustPermission: 'publish'
  }), 'trustPermission', EXIT_CODES.usageError);
});

test('write concurrency above one is rejected as a usage error', () => {
  invalid(JSON.stringify({ ...VALID_CONFIG, writeConcurrency: 2 }), 'writeConcurrency', EXIT_CODES.usageError);
});

test('secret-bearing values and keys are policy blocks with redacted errors', () => {
  const sentinel = 'ghp_abcdefghijklmnopqrstuvwxyz';
  const byValue = parse(JSON.stringify({ ...VALID_CONFIG, entryReference: sentinel }));
  assert.equal(byValue.ok, false);
  if (!byValue.ok) {
    assert.equal(byValue.exitCode, EXIT_CODES.policyBlock);
    assert.match(byValue.error, /field=entryReference/);
    assert.match(byValue.error, /\[REDACTED\]/);
    assert.ok(!byValue.error.includes(sentinel));
  }

  const byKey = parse(JSON.stringify({ ...VALID_CONFIG, token: sentinel }));
  assert.equal(byKey.ok, false);
  if (!byKey.ok) {
    assert.equal(byKey.exitCode, EXIT_CODES.policyBlock);
    assert.match(byKey.error, /field=token/);
    assert.match(byKey.error, /\[REDACTED\]/);
    assert.ok(!byKey.error.includes(sentinel));
  }
});

test('nested secret-bearing keys are policy blocks with redacted errors', () => {
  const sentinel = 'sk-ant-abcdefghijklmnopqrst';
  const result = parse(JSON.stringify({
    ...VALID_CONFIG,
    provider: { privateKey: sentinel }
  }));
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, EXIT_CODES.policyBlock);
    assert.match(result.error, /field=provider\.privateKey/);
    assert.ok(!result.error.includes(sentinel));
    assert.match(result.error, /\[REDACTED\]/);
  }
});

test('secret sentinel in malformed JSON is a redacted policy block', () => {
  const sentinel = 'ghp_abcdefghijklmnopqrstuvwxyz';
  const result = parse(`{"schemaVersion":1,"entryReference":"${sentinel}",`);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, EXIT_CODES.policyBlock);
    assert.match(result.error, /\[REDACTED\]/);
    assert.ok(!result.error.includes(sentinel));
  }
});

test('secret sentinel wins over an unknown schemaVersion', () => {
  const sentinel = 'github_pat_abcdefghijklmnopqrstuvwxyz';
  const result = parse(JSON.stringify({ ...VALID_CONFIG, schemaVersion: 2, entryReference: sentinel }));
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, EXIT_CODES.policyBlock);
    assert.match(result.error, /\[REDACTED\]/);
    assert.ok(!result.error.includes(sentinel));
  }
});

test('secret sentinel wins over an unknown field', () => {
  const sentinel = 'AKIAIOSFODNN7EXAMPLE';
  const result = parse(JSON.stringify({ ...VALID_CONFIG, unexpectedField: sentinel }));
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, EXIT_CODES.policyBlock);
    assert.match(result.error, /\[REDACTED\]/);
    assert.ok(!result.error.includes(sentinel));
  }
});

test('omitted trustPermission and writeConcurrency use safe defaults', () => {
  const config = { ...VALID_CONFIG } as Partial<typeof VALID_CONFIG>;
  delete config.trustPermission;
  delete config.writeConcurrency;
  const result = parse(JSON.stringify(config));
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.config.trustPermission, 'stage-only');
    assert.equal(result.config.writeConcurrency, 1);
  }
});

test('explicit invalid trustPermission and writeConcurrency remain rejected', () => {
  invalid(JSON.stringify({ ...VALID_CONFIG, trustPermission: 'allow-publish' }), 'trustPermission', EXIT_CODES.usageError);
  invalid(JSON.stringify({ ...VALID_CONFIG, writeConcurrency: 2 }), 'writeConcurrency', EXIT_CODES.usageError);
});

test('optional probeMode is omitted by default and local is accepted', () => {
  const result = parse(JSON.stringify(VALID_CONFIG));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.config.probeMode, undefined);
  assert.ok(!serializeConfig(result.config).includes('probeMode'));

  const local = parse(JSON.stringify({ ...VALID_CONFIG, probeMode: 'local' }));
  assert.equal(local.ok, true);
  if (local.ok) assert.equal(local.config.probeMode, 'local');
});
