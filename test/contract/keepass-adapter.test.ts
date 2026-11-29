// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createKeepassAdapter,
  KPEX_PASSKEY_ATTRIBUTE_NAMES,
  type KeepassCliCall,
  type KeepassCliRunResult,
  type KeepassRequest
} from '../../src/keepass-adapter.js';
import { createStrictKeepassCli, TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';

const ROOT = {
  cliPath: '/usr/bin/keepassxc-cli',
  databasePath: '/home/dev/passwords.kdbx',
  entryReference: 'npm/publisher'
};

const VERIFIED = Object.freeze({
  version: true,
  'entry-metadata': true,
  totp: true,
  'protected-attribute': true
});

function fakeCli(result: KeepassCliRunResult = {}) {
  const calls: KeepassCliCall[] = [];
  return {
    calls,
    run: (call: KeepassCliCall) => {
      calls.push(call);
      return result;
    }
  };
}

function baseRequest(overrides: Partial<KeepassRequest> = {}): KeepassRequest {
  return {
    root: ROOT,
    operation: 'entry-metadata',
    argv: [],
    env: {},
    cli: fakeCli().run,
    securePrompt: () => 'sk-contract-unlock-secret123',
    ...overrides
  };
}

test('secret-bearing argv and environment flags are rejected before any CLI call', () => {
  for (const argv of ['--password=sk-contract-secret123', '--password-file', '--pw'] as const) {
    const cli = createStrictKeepassCli();
    const adapter = createKeepassAdapter();
    const result = adapter.inspectEntry(baseRequest({ argv: [argv], cli: cli.run }));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.exitCode, 3);
      assert.match(result.error, /\[REDACTED\]/);
      assert.ok(!result.error.includes('sk-contract-secret123'));
    }
    assert.deepEqual(cli.calls, []);
  }

  for (const envName of ['KEEPASSXC_PASSWORD', 'KEEPASSXC_PW', 'KPEX_UNLOCK_SECRET'] as const) {
    const cli = createStrictKeepassCli();
    const adapter = createKeepassAdapter();
    const result = adapter.inspectEntry(baseRequest({
      env: { [envName]: 'ghp_contractsecret123' },
      cli: cli.run
    }));
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.exitCode, 3);
    assert.deepEqual(cli.calls, []);
  }
});

test('version detection does not require a secure prompt', () => {
  const cli = createStrictKeepassCli({ stdout: 'KeePassXC 2.7.7' });
  const adapter = createKeepassAdapter();
  const result = adapter.inspectEntry(baseRequest({
    operation: 'version',
    securePrompt: undefined,
    cli: cli.run
  }));
  assert.equal(result.ok, true);
  assert.equal(cli.calls.length, 1);
});

test('caller argv is rejected for every operation including version', () => {
  const adapter = createKeepassAdapter();
  for (const operation of ['version', 'entry-metadata', 'totp', 'protected-attribute'] as const) {
    const cli = createStrictKeepassCli({ stdout: 'KeePassXC 2.7.7' });
    const result = adapter.inspectEntry(baseRequest({
      operation,
      argv: ['--password-file'],
      cli: cli.run
    }));
    assert.equal(result.ok, false, operation);
    if (!result.ok) assert.equal(result.exitCode, 3);
    assert.deepEqual(cli.calls, [], operation);
  }
});

test('adapter returns NEEDS_USER_ACTION when no secure prompt is available', () => {
  const adapter = createKeepassAdapter();
  const result = adapter.inspectEntry(baseRequest({ securePrompt: undefined }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.exitCode, 4);
});

test('detection and entry metadata use only read-only argv and record no secret channels', () => {
  const cli = createStrictKeepassCli({ stdout: 'KeePassXC 2.7.7\nTitle: npm/publisher\n' });
  const adapter = createKeepassAdapter();
  const result = adapter.inspectEntry(baseRequest({ cli: cli.run }));

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.exitCode, 0);
    assert.equal(result.operation, 'entry-metadata');
    assert.equal(result.verification, 'mock-or-contract-only');
    assert.equal(result.manualGate, 'PENDING');
    assert.deepEqual(result.stdout, ['KeePassXC 2.7.7', 'Title: npm/publisher']);
    assert.ok(!Object.values(result).some((value) => typeof value === 'string' && value.includes('sk-contract-unlock-secret123')));
  }
  assert.equal(cli.calls.length, 2);
  assert.deepEqual(cli.calls[0]?.argv, ['--version']);
  assert.deepEqual(cli.calls[0]?.env, {});
  assert.ok(!('stdin' in (cli.calls[0] as unknown as Record<string, unknown>)));
  assert.deepEqual(cli.calls[1]?.argv, ['show', ROOT.databasePath, ROOT.entryReference]);
  assert.deepEqual(cli.calls[1]?.env, {});
  assert.ok(!('stdin' in (cli.calls[1] as unknown as Record<string, unknown>)));
});

test('TOTP and protected-attribute reads require verified fake-CLI behavior', () => {
  const cli = createStrictKeepassCli({ stdout: '123456' });
  const adapter = createKeepassAdapter({ verifiedOperations: VERIFIED });
  const result = adapter.inspectEntry(baseRequest({
    operation: 'totp',
    attribute: 'Totp',
    cli: cli.run
  }));

  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.operation, 'totp');
  assert.equal(cli.calls.length, 2);
  assert.deepEqual(cli.calls[1]?.argv, [
    'show', '-a', 'Totp', ROOT.databasePath, ROOT.entryReference
  ]);
});

test('passkey attribute reads are disabled unless the unverified experiment is explicitly on', () => {
  const cli = createStrictKeepassCli({ stdout: 'value' });
  const adapter = createKeepassAdapter();
  for (const attribute of KPEX_PASSKEY_ATTRIBUTE_NAMES) {
    const result = adapter.inspectEntry(baseRequest({
      operation: 'protected-attribute',
      attribute,
      cli: cli.run
    }));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.exitCode, 3);
      assert.match(result.error, /unverified/i);
    }
  }

  const enabled = createKeepassAdapter({
    verifiedOperations: VERIFIED,
    unverifiedReadonlyExperiment: true
  });
  const experiment = enabled.inspectEntry(baseRequest({
    operation: 'protected-attribute',
    attribute: KPEX_PASSKEY_ATTRIBUTE_NAMES[0],
    cli: cli.run
  }));
  assert.equal(experiment.ok, true);
  if (experiment.ok) {
    assert.equal(experiment.readOnly, true);
    assert.equal(experiment.passkeyUse, 'disabled');
    assert.equal(experiment.manualGate, 'PENDING');
  }
});

test('version verification failure is operational and leaves no secret in result text', () => {
  const cli = createStrictKeepassCli({ stdout: '' });
  const adapter = createKeepassAdapter();
  const result = adapter.inspectEntry(baseRequest({ cli: cli.run }));
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, 1);
    assert.ok(!result.error.includes('sk-contract-unlock-secret123'));
  }
  assert.equal(cli.calls.length, 1);
});

test('runner failures are redacted operational failures', () => {
  const cli = {
    calls: [] as KeepassCliCall[],
    run: (call: KeepassCliCall) => {
      cli.calls.push(call);
      return { stdout: '', stderr: 'spawn failed with sk-contract-secret123', exitCode: 1 };
    }
  };
  const adapter = createKeepassAdapter();
  const result = adapter.inspectEntry(baseRequest({ cli: cli.run }));
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, 1);
    assert.match(result.error, /\[REDACTED\]/);
    assert.ok(!result.error.includes('sk-contract-secret123'));
  }
});

test('request-level experiment opt-in remains read-only and unverified', () => {
  const cli = createStrictKeepassCli({ stdout: 'experiment-value' });
  const adapter = createKeepassAdapter({ verifiedOperations: VERIFIED });
  const result = adapter.inspectEntry(baseRequest({
    operation: 'protected-attribute',
    attribute: KPEX_PASSKEY_ATTRIBUTE_NAMES[1],
    unverifiedReadonlyExperiment: true,
    cli: cli.run
  }));

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.unverified, true);
    assert.equal(result.readOnly, true);
    assert.equal(result.passkeyUse, 'disabled');
  }
  assert.equal(cli.calls.length, 2);
});

test('CLI stdout sentinel is redacted in the returned result', () => {
  const cli = createStrictKeepassCli({
    resultFor: (_call, index) => ({
      stdout: index === 0 ? 'KeePassXC 2.7.7' : `Title: ${TEST_SENTINELS.github}`,
      stderr: '',
      exitCode: 0
    })
  });
  const adapter = createKeepassAdapter();
  const result = adapter.inspectEntry(baseRequest({ cli: cli.run }));
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.ok(!JSON.stringify(result).includes(TEST_SENTINELS.github));
    assert.ok(result.stdout.some((line) => line.includes('[REDACTED]')));
  }
});

test('keyfile-only entry metadata uses real CLI argv and needs no secure prompt', () => {
  const keyfilePath = '/home/dev/npm-publisher.keyx';
  const cli = createStrictKeepassCli({ stdout: 'Title: npm/publisher' });
  const adapter = createKeepassAdapter();
  const result = adapter.inspectEntry(baseRequest({
    root: { ...ROOT, keyfilePath },
    securePrompt: undefined,
    cli: cli.run
  }));

  assert.equal(result.ok, true);
  assert.equal(cli.calls.length, 2);
  assert.deepEqual(cli.calls[1]?.argv, [
    'show', '-k', keyfilePath, '--no-password', ROOT.databasePath, ROOT.entryReference
  ]);
  assert.deepEqual(cli.calls[1]?.env, {});
});

test('password-bearing mode still requires a secure prompt without a keyfile', () => {
  const cli = createStrictKeepassCli({ stdout: 'Title: npm/publisher' });
  const adapter = createKeepassAdapter();
  const result = adapter.inspectEntry(baseRequest({
    securePrompt: undefined,
    cli: cli.run
  }));

  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.exitCode, 4);
  assert.deepEqual(cli.calls, []);
});

test('unsupported legacy argv tokens are rejected before any CLI call', () => {
  const adapter = createKeepassAdapter();
  for (const token of ['--no-interactive', 'version', '--username', '--url', '--notes']) {
    const cli = createStrictKeepassCli({ stdout: 'KeePassXC 2.7.7' });
    const result = adapter.inspectEntry(baseRequest({ argv: [token], cli: cli.run }));

    assert.equal(result.ok, false, token);
    if (!result.ok) assert.equal(result.exitCode, 3, token);
    assert.deepEqual(cli.calls, [], token);
  }
});

test('logical field names are mapped to canonical KeePassXC attribute names', () => {
  const cli = createStrictKeepassCli({ stdout: 'field-value' });
  const adapter = createKeepassAdapter({ verifiedOperations: VERIFIED });
  const mappings = [
    ['username', 'UserName'],
    ['USERNAME', 'UserName'],
    ['url', 'URL'],
    ['notes', 'Notes']
  ] as const;

  for (const [attribute, expected] of mappings) {
    const start = cli.calls.length;
    const result = adapter.inspectEntry(baseRequest({
      operation: 'protected-attribute',
      attribute,
      cli: cli.run
    }));

    assert.equal(result.ok, true, attribute);
    assert.deepEqual(cli.calls[start + 1]?.argv, [
      'show', '-a', expected, ROOT.databasePath, ROOT.entryReference
    ], attribute);
  }
});

test('protected attribute reads are blocked before any CLI call without plaintext in errors', () => {
  const adapter = createKeepassAdapter({ verifiedOperations: VERIFIED });
  const plaintext = 'an-arbitrary-database-password-that-redact-cannot-mask';
  const cases = [
    { operation: 'protected-attribute' as const, attribute: 'Password' },
    { operation: 'protected-attribute' as const, attribute: 'password' },
    { operation: 'protected-attribute' as const, attribute: 'PASSWORD' },
    { operation: 'entry-metadata' as const, attribute: 'Password' }
  ];

  for (const { operation, attribute } of cases) {
    const cli = createStrictKeepassCli({ stdout: plaintext });
    const result = adapter.inspectEntry(baseRequest({
      operation,
      attribute,
      securePrompt: () => plaintext,
      cli: cli.run
    }));

    assert.equal(result.ok, false, attribute);
    if (!result.ok) {
      assert.equal(result.exitCode, 3, attribute);
      assert.match(result.error, /protected attribute/i, attribute);
      assert.ok(!result.error.includes(plaintext), attribute);
    }
    assert.deepEqual(cli.calls, [], attribute);
  }
});
