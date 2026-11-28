// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const CLI_PATH = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CONFIG_PATH_ENV = 'NPM_PASSKEY_CONFIG_PATH';

const CONFIG = {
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

function spawnCli(args: readonly string[], env: Record<string, string>) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', CLI_PATH, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...env }
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

test('e2e setup writes valid non-secret JSON to an env-injected config path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'npm-passkey-setup-e2e-'));
  const configPath = join(dir, 'config.json');
  try {
    const result = spawnCli(['setup', JSON.stringify(CONFIG)], { [CONFIG_PATH_ENV]: configPath });
    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
    assert.match(result.stdout, /CONFIG WRITTEN/);
    assert.ok(existsSync(configPath));
    assert.deepEqual(JSON.parse(readFileSync(configPath, 'utf8')), CONFIG);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('e2e setup creates the default config parent directory when it does not exist', () => {
  const dir = mkdtempSync(join(tmpdir(), 'npm-passkey-setup-default-e2e-'));
  const appData = join(dir, 'missing-appdata');
  const configPath = join(appData, 'npm-passkey-publisher', 'config.json');
  try {
    assert.ok(!existsSync(appData));
    const result = spawnCli(['setup', JSON.stringify(CONFIG)], {
      APPDATA: appData,
      NPM_PASSKEY_CONFIG_PATH: ''
    });
    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
    assert.match(result.stdout, /CONFIG WRITTEN/);
    assert.ok(existsSync(configPath));
    assert.deepEqual(JSON.parse(readFileSync(configPath, 'utf8')), CONFIG);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
