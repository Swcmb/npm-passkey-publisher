// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../../src/cli.js';

test('runCli writes stdout and stderr through the supplied sinks and returns exit code', async () => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const exitCode = await runCli(['frobnicate'], {
    writeStdout: (text) => stdout.push(text),
    writeStderr: (text) => stderr.push(text)
  });

  assert.equal(exitCode, 2);
  assert.equal(stdout.join(''), '');
  assert.match(stderr.join(''), /UNKNOWN COMMAND/);
});

test('runCli routes setup with an inline config through the injected local writer', async () => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const config = {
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
  const dir = mkdtempSync(join(tmpdir(), 'npm-passkey-cli-setup-'));
  const configPath = join(dir, 'config.json');
  const previous = process.env.NPM_PASSKEY_CONFIG_PATH;
  process.env.NPM_PASSKEY_CONFIG_PATH = configPath;
  let exitCode: number;
  try {
    exitCode = await runCli(['setup', JSON.stringify(config)], {
      writeStdout: (text) => stdout.push(text),
      writeStderr: (text) => stderr.push(text)
    });
  } finally {
    if (previous === undefined) delete process.env.NPM_PASSKEY_CONFIG_PATH;
    else process.env.NPM_PASSKEY_CONFIG_PATH = previous;
    rmSync(dir, { recursive: true, force: true });
  }

  assert.equal(exitCode, 0);
  assert.match(stdout.join(''), /CONFIG WRITTEN/);
  assert.equal(stderr.join(''), '');
});
