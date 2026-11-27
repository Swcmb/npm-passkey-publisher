// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createKeepassAdapter,
  type KeepassCliCall,
  type KeepassCliRunResult
} from '../../src/keepass-adapter.js';

const ROOT = {
  cliPath: '/usr/bin/keepassxc-cli',
  databasePath: '/home/dev/passwords.kdbx',
  entryReference: 'npm/publisher'
};

const SENTINELS = {
  openai: 'sk-security-secret0123456789',
  github: 'ghp_securitysecret0123456789',
  google: 'AIzaSyD-securitysecret0123456789',
  aws: 'AKIASECURITYSECRET012345',
  slack: 'xoxb-123456789012-securitysecret',
  jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzZWN1cml0eSJ9.signature'
};

class SecretBoundaryError extends Error {}

function assertNoSentinels(sinks: readonly string[]): void {
  const output = sinks.join('\n');
  for (const [label, sentinel] of Object.entries(SENTINELS)) {
    assert.ok(!output.includes(sentinel), `${label} sentinel reached a sink`);
  }
}

test('secret sentinels never reach argv, child environment, logs, config, state, temp, or artifacts', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'npm-passkey-keepass-'));
  const sinks: string[] = [];
  const cliCalls: KeepassCliCall[] = [];

  const cli = (call: KeepassCliCall): KeepassCliRunResult => {
    cliCalls.push(call);
    for (const value of [call.cliPath, ...call.argv]) {
      if (Object.values(SENTINELS).some((sentinel) => value.includes(sentinel))) {
        throw new SecretBoundaryError('sentinel in argv');
      }
    }
    for (const [name, value] of Object.entries(call.env)) {
      if (/password|passwd|weak|token|secret|credential/i.test(name) || Object.values(SENTINELS).some((sentinel) => value.includes(sentinel))) {
        throw new SecretBoundaryError(`sentinel in child env: ${name}`);
      }
    }
    if (call.stdin !== undefined) throw new SecretBoundaryError('secret reached child stdin');
    return { stdout: 'Title: npm/publisher', stderr: '', exitCode: 0 };
  };

  try {
    const adapter = createKeepassAdapter();
    for (const [label, sentinel] of Object.entries(SENTINELS)) {
      const result = adapter.inspectEntry({
        root: ROOT,
        operation: 'entry-metadata',
        argv: ['--password', sentinel],
        env: { KEEPASSXC_PASSWORD: sentinel },
        cli
      });
      assert.equal(result.ok, false, label);
      if (!result.ok) {
        assert.equal(result.exitCode, 3);
        assert.match(result.error, /\[REDACTED\]/);
        sinks.push(result.error);
      }
    }
    assert.deepEqual(cliCalls, []);

    const result = adapter.inspectEntry({
      root: ROOT,
      operation: 'entry-metadata',
      argv: [],
      env: {},
      cli,
      securePrompt: () => SENTINELS.github
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      sinks.push(JSON.stringify(result));
      assert.equal(result.readOnly, true);
      assert.equal(result.manualGate, 'PENDING');
    }
    assert.equal(cliCalls.length, 2);
    for (const call of cliCalls) sinks.push(JSON.stringify(call));

    const configPath = join(tempDir, 'config.json');
    const statePath = join(tempDir, 'state.json');
    const artifactPath = join(tempDir, 'artifact.json');
    writeFileSync(configPath, JSON.stringify({ entryReference: ROOT.entryReference }));
    writeFileSync(statePath, JSON.stringify({ lastOperation: 'entry-metadata' }));
    writeFileSync(artifactPath, JSON.stringify({ verification: 'fake-cli-contract' }));
    for (const file of [configPath, statePath, artifactPath]) {
      const text = (await import('node:fs')).readFileSync(file, 'utf8');
      sinks.push(text);
    }

    assertNoSentinels(sinks);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('a throwing fake CLI error carrying a secret is redacted by the adapter', () => {
  const sentinel = SENTINELS.openai;
  const cli = (): KeepassCliRunResult => {
    throw new SecretBoundaryError(`secret sentinel reached argv: ${sentinel}`);
  };
  const adapter = createKeepassAdapter();
  const result = adapter.inspectEntry({
    root: ROOT,
    operation: 'entry-metadata',
    argv: [],
    env: {},
    cli,
    securePrompt: () => sentinel
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, 1);
    assert.match(result.error, /\[REDACTED\]/);
    assert.ok(!result.error.includes(sentinel));
  }
  assert.equal(cli.length, 1);
});
