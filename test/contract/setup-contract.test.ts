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

test('setup contract writes only the FR-C2 field set as non-secret JSON', () => {
  const writes: Array<{ path: string; text: string }> = [];
  const context: RouteContext = {
    configText: JSON.stringify(VALID_CONFIG),
    configPath: '/tmp/setup-contract/config.json',
    configWrite: (path, text) => { writes.push({ path, text }); },
    spawn: () => { throw new Error('unexpected spawn'); },
    registry: {
      publish: () => { throw new Error('unexpected registry.publish'); },
      write: () => { throw new Error('unexpected registry.write'); }
    }
  };
  const result = routeCommand(['setup', JSON.stringify(VALID_CONFIG)], context);

  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(writes.length, 1);
  const written = writes[0];
  assert.ok(written);
  assert.deepEqual(JSON.parse(written.text), VALID_CONFIG);
  assert.deepEqual(Object.keys(JSON.parse(written.text)).sort(), Object.keys(VALID_CONFIG).sort());
  assert.match(result.stdout, /CONFIG WRITTEN/);
});
