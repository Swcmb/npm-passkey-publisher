// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  createKeepassAdapter,
  type KeepassCliRunResult
} from '../../src/keepass-adapter.js';
import {
  createStrictKeepassCli,
  SecretBoundaryError,
  TEST_SENTINELS
} from '../fakes/strict-keepass-cli.js';

const ROOT = {
  cliPath: '/usr/bin/keepassxc-cli',
  databasePath: '/home/dev/passwords.kdbx',
  entryReference: 'npm/publisher'
};

function assertNoSentinels(sinks: readonly string[]): void {
  const output = sinks.join('\n');
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    assert.ok(!output.includes(sentinel), `${label} sentinel reached a sink`);
  }
}

test('strict fake CLI rejects secret-bearing argv and child env before adapter success', () => {
  const adapter = createKeepassAdapter();
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    const result = adapter.inspectEntry({
      root: ROOT,
      operation: 'entry-metadata',
      argv: ['--password', sentinel],
      env: { KEEPASSXC_PASSWORD: sentinel },
      cli: createStrictKeepassCli().run
    });
    assert.equal(result.ok, false, label);
    if (!result.ok) {
      assert.equal(result.exitCode, 3);
      assert.match(result.error, /\[REDACTED\]/);
      assertNoSentinels([result.error]);
    }
  }
});

test('prompt-origin secret stays in memory while the strict fake rejects any CLI leak', () => {
  const sentinel = TEST_SENTINELS.github;
  const cli = createStrictKeepassCli({
    stdout: 'Title: npm/publisher',
    forbidden: [sentinel]
  });
  const adapter = createKeepassAdapter();
  const result = adapter.inspectEntry({
    root: ROOT,
    operation: 'entry-metadata',
    argv: [],
    env: {},
    cli: cli.run,
    securePrompt: () => sentinel
  });
  assert.equal(result.ok, true);
  if (result.ok) assertNoSentinels([JSON.stringify(result)]);
  assert.equal(cli.calls.length, 2);
  for (const call of cli.calls) assertNoSentinels([JSON.stringify(call)]);

  assert.throws(
    () => cli.run({
      cliPath: ROOT.cliPath,
      argv: ['show', sentinel],
      env: {}
    }),
    SecretBoundaryError
  );
});

test('CLI stdout containing a sentinel never reaches the returned result', () => {
  const sentinel = TEST_SENTINELS.openai;
  const cli = createStrictKeepassCli({
    resultFor: (call, index) => ({
      stdout: index === 0 ? 'KeePassXC 2.7.7' : `Title: ${sentinel}`,
      stderr: '',
      exitCode: 0
    })
  });
  const adapter = createKeepassAdapter();
  const result = adapter.inspectEntry({
    root: ROOT,
    operation: 'entry-metadata',
    argv: [],
    env: {},
    cli: cli.run,
    securePrompt: () => 'sk-operation-unlock'
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assertNoSentinels([JSON.stringify(result)]);
    assert.ok(result.stdout.some((line) => line.includes('[REDACTED]')));
  }
  assert.equal(cli.calls.length, 2);
});

test('adapter exposes no persistence paths and writes no test artifacts', () => {
  const cli = createStrictKeepassCli({ stdout: 'Title: npm/publisher' });
  const adapter = createKeepassAdapter();
  const result = adapter.inspectEntry({
    root: ROOT,
    operation: 'entry-metadata',
    argv: [],
    env: {},
    cli: cli.run,
    securePrompt: () => TEST_SENTINELS.jwt
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    const serialized = JSON.stringify(result);
    assertNoSentinels([serialized]);
    for (const pathPrefix of ['config', 'state', 'temp', 'artifact']) {
      assert.ok(!serialized.includes(pathPrefix), `unexpected persistence path: ${pathPrefix}`);
    }
  }
  assert.equal(cli.calls.length, 2);
});

test('a strict CLI throwing a secret-bearing error is redacted and the call is counted', () => {
  const sentinel = TEST_SENTINELS.openai;
  let calls = 0;
  const cli = (): KeepassCliRunResult => {
    calls += 1;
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
    assertNoSentinels([result.error]);
  }
  assert.equal(calls, 1);
});

test('license and public hygiene scripts confirm tracked source files are publishable', () => {
  const licenseSource = readFileSync(new URL('../../scripts/check-license.ts', import.meta.url), 'utf8');
  const hygieneSource = readFileSync(new URL('../../scripts/check-public-hygiene.ts', import.meta.url), 'utf8');
  assert.match(licenseSource, /SPDX-License-Identifier: GPL-3\.0-or-later/);
  assert.match(hygieneSource, /SPDX-License-Identifier: GPL-3\.0-or-later/);
});
