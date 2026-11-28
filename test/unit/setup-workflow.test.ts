// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { COMMANDS, renderHelp, routeCommand, type RouteContext } from '../../src/commands.js';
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

const SECRET_SENTINEL = 'ghp_abcdefghijklmnopqrstuvwxyz';

interface SetupFakes {
  writes: Array<{ path: string; text: string }>;
  calls: string[];
  spawn: (...args: unknown[]) => never;
  registry: { publish: (...args: unknown[]) => never; write: (...args: unknown[]) => never };
}

function createFakes(): SetupFakes {
  const writes: Array<{ path: string; text: string }> = [];
  const calls: string[] = [];
  const record = (label: string): never => {
    calls.push(label);
    throw new Error(`unexpected external call: ${label}`);
  };
  return {
    writes,
    calls,
    spawn: (...args: unknown[]) => record(`spawn:${JSON.stringify(args)}`),
    registry: {
      publish: (...args: unknown[]) => record(`registry.publish:${JSON.stringify(args)}`),
      write: (...args: unknown[]) => record(`registry.write:${JSON.stringify(args)}`)
    }
  };
}

function setupContext(fakes: SetupFakes, configText: string, configPath = '/tmp/npm-passkey-publisher/config.json'): RouteContext {
  return {
    configText,
    configPath,
    configWrite: (path, text) => { fakes.writes.push({ path, text }); },
    spawn: fakes.spawn,
    registry: fakes.registry
  };
}

test('setup is available in the registry and help with real JSON input and local-write effects', () => {
  const command = COMMANDS.find((candidate) => candidate.name === 'setup');
  assert.ok(command);
  assert.equal(command.status, 'available');
  assert.equal(command.inputs, 'configuration JSON string');
  assert.match(command.effects, /local config write/i);
  assert.equal(command.confirmations, 'none; inline JSON is the explicit configuration');
  const help = renderHelp();
  assert.match(help, /^- setup \[available\]$/m);
  assert.match(help, /Inputs: configuration JSON string/);
});

test('setup writes validated non-secret JSON to the injected config path', () => {
  const fakes = createFakes();
  const configPath = 'C:\\tmp\\setup-test\\config.json';
  const result = routeCommand(['setup', JSON.stringify(VALID_CONFIG)], setupContext(fakes, JSON.stringify(VALID_CONFIG), configPath));

  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /CONFIG WRITTEN/);
  assert.equal(result.stderr, '');
  assert.deepEqual(fakes.writes, [{ path: configPath, text: JSON.stringify(VALID_CONFIG, null, 2) }]);
  assert.deepEqual(fakes.calls, []);
});

test('setup reports missing JSON input as a usage error without writing', () => {
  const fakes = createFakes();
  const result = routeCommand(['setup'], setupContext(fakes, ''));

  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.match(result.stderr, /MISSING ARGUMENT: setup <json>/);
  assert.equal(result.stdout, '');
  assert.deepEqual(fakes.writes, []);
  assert.deepEqual(fakes.calls, []);
});

test('setup validates schema, path, enum, and incompatible values before writing', () => {
  const invalidConfigs = [
    JSON.stringify({ ...VALID_CONFIG, schemaVersion: 2 }),
    JSON.stringify({ ...VALID_CONFIG, registryUrl: 'ftp://registry.example.invalid' }),
    JSON.stringify({ ...VALID_CONFIG, keepassCliPath: 'keepassxc-cli' }),
    JSON.stringify({ ...VALID_CONFIG, databasePath: 'passwords.kdbx' }),
    JSON.stringify({ ...VALID_CONFIG, browserEngine: 'safari' }),
    JSON.stringify({ ...VALID_CONFIG, publishMode: 'direct', trustPermission: 'publish' }),
    JSON.stringify({ ...VALID_CONFIG, writeConcurrency: 2 }),
    '{'
  ];

  for (const configText of invalidConfigs) {
    const fakes = createFakes();
    const result = routeCommand(['setup', configText], setupContext(fakes, configText));
    assert.equal(result.exitCode, EXIT_CODES.usageError, configText);
    assert.match(result.stderr, /CONFIG INVALID/);
    assert.equal(result.stdout, '');
    assert.deepEqual(fakes.writes, [], configText);
    assert.deepEqual(fakes.calls, [], configText);
  }
});

test('setup blocks secret-bearing keys and values with redaction before writing', () => {
  const fixtures = [
    JSON.stringify({ ...VALID_CONFIG, entryReference: SECRET_SENTINEL }),
    JSON.stringify({ ...VALID_CONFIG, token: SECRET_SENTINEL })
  ];

  for (const configText of fixtures) {
    const fakes = createFakes();
    const result = routeCommand(['setup', configText], setupContext(fakes, configText));

    assert.equal(result.exitCode, EXIT_CODES.policyBlock, configText);
    assert.match(result.stderr, /\[REDACTED\]/);
    assert.ok(!result.stdout.includes(SECRET_SENTINEL));
    assert.ok(!result.stderr.includes(SECRET_SENTINEL));
    assert.deepEqual(fakes.writes, [], configText);
    assert.deepEqual(fakes.calls, [], configText);
  }
});

test('setup maps a thrown config write to a redacted operational failure without throwing', () => {
  const fakes = createFakes();
  const sentinel = 'ghp_writefailure0123456789';
  const context = setupContext(fakes, JSON.stringify(VALID_CONFIG));
  context.configWrite = () => { throw new Error(`disk write failed ${sentinel}`); };
  let result: ReturnType<typeof routeCommand> | undefined;

  assert.doesNotThrow(() => {
    result = routeCommand(['setup', JSON.stringify(VALID_CONFIG)], context);
  });
  assert.ok(result);
  assert.equal(result.exitCode, EXIT_CODES.operationalFailure);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^OPERATIONAL FAILURE:/);
  assert.match(result.stderr, /\[REDACTED\]/);
  assert.ok(!result.stderr.includes(sentinel));
});
