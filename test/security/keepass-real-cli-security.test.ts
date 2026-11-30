// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import childProcess from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../../src/cli.js';
import { routeCommand } from '../../src/commands.js';
import { createKeepassAdapter } from '../../src/keepass-adapter.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { createStrictKeepassCli, TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';

interface CapturedCall {
  file: string;
  argv: readonly string[];
  options: Record<string, unknown>;
}

type Spy = typeof childProcess.execFileSync;

function withSpy<T>(
  impl: (...args: unknown[]) => unknown,
  body: (captured: CapturedCall[]) => T
): T {
  const captured: CapturedCall[] = [];
  const original = childProcess.execFileSync;
  childProcess.execFileSync = ((file: string, argv: readonly string[], options: Record<string, unknown>) => {
    captured.push({ file, argv, options });
    return impl(file, argv, options);
  }) as unknown as Spy;
  try {
    return body(captured);
  } finally {
    childProcess.execFileSync = original;
  }
}

const BASE_CONFIG = Object.freeze({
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
});

const KEYFILE = 'C:\\keys\\publisher.keyfile';
const SENTINELS = Object.values(TEST_SENTINELS);

function noLeak(text: string): void {
  for (const sentinel of SENTINELS) {
    assert.equal(text.includes(sentinel), false, `secret sentinel leaked: ${sentinel}`);
  }
}

test('real boundary never passes secrets, enablement flags or parent env into the child', () => {
  const savedKeyfile = process.env.NPM_PASSKEY_KEEPASS_KEYFILE;
  const savedGate = process.env.keepassRealAdapter;
  process.env.NPM_PASSKEY_KEEPASS_KEYFILE = TEST_SENTINELS.github;
  process.env.keepassRealAdapter = 'true';
  try {
    withSpy((_file: unknown, argv: unknown) => {
      if ((argv as readonly string[])[0] === '--version') return 'KeePassXC 2.7.6\n';
      return `Title: npm/publisher\nnotes=${TEST_SENTINELS.jwt}\n`;
    }, (captured) => {
      const result = routeCommand(['auth', 'keepass-read'], {
        keepassRead: {
          configText: JSON.stringify({ ...BASE_CONFIG, keepassRealAdapter: true }),
          keyfilePath: KEYFILE
        }
      });
      assert.equal(result.exitCode, EXIT_CODES.success);
      assert.equal(captured.length, 2);
      for (const call of captured) {
        assert.deepEqual(call.options.env, {});
        assert.equal(Object.hasOwn(call.options, 'shell'), false);
        noLeak(JSON.stringify(call));
      }
      noLeak(JSON.stringify(result));
      assert.match(result.stdout, /\[REDACTED\]/);
    });
  } finally {
    if (savedKeyfile === undefined) delete process.env.NPM_PASSKEY_KEEPASS_KEYFILE;
    else process.env.NPM_PASSKEY_KEEPASS_KEYFILE = savedKeyfile;
    if (savedGate === undefined) delete process.env.keepassRealAdapter;
    else process.env.keepassRealAdapter = savedGate;
  }
});

test('gate off returns NEEDS_USER_ACTION exit 4 and makes no CLI call', () => {
  for (const configText of [
    JSON.stringify(BASE_CONFIG),
    JSON.stringify({ ...BASE_CONFIG, keepassRealAdapter: false })
  ]) {
    withSpy(() => { throw new Error('CLI MUST NOT BE CALLED'); }, (captured) => {
      const result = routeCommand(['auth', 'keepass-read'], {
        keepassRead: { configText, keyfilePath: KEYFILE }
      });
      assert.equal(captured.length, 0);
      assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /NEEDS_USER_ACTION/);
      assert.match(result.stderr, /no KeePassXC CLI call was made/);
    });
  }
});

test('missing keyfile fails closed with exit 4 before any CLI call', () => {
  withSpy(() => { throw new Error('CLI MUST NOT BE CALLED'); }, (captured) => {
    const result = routeCommand(['auth', 'keepass-read'], {
      keepassRead: { configText: JSON.stringify({ ...BASE_CONFIG, keepassRealAdapter: true }) }
    });
    assert.equal(captured.length, 0);
    assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
    assert.match(result.stderr, /NPM_PASSKEY_KEEPASS_KEYFILE/);
  });
});

test('protected-attribute denylist is enforced before any CLI call at the real boundary', () => {
  const cli = createStrictKeepassCli({ stdout: `Password: ${TEST_SENTINELS.openai}\n` });
  const result = createKeepassAdapter().inspectEntry({
    root: {
      cliPath: BASE_CONFIG.keepassCliPath,
      databasePath: BASE_CONFIG.databasePath,
      entryReference: BASE_CONFIG.entryReference,
      keyfilePath: KEYFILE
    },
    operation: 'entry-metadata',
    attribute: 'Password',
    argv: [],
    env: {},
    cli: cli.run
  });
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(cli.calls.length, 0);
  noLeak(JSON.stringify(result));
});

test('secret-bearing argv and env are rejected before the real runner is created', () => {
  const cli = createStrictKeepassCli();
  const adapter = createKeepassAdapter();
  const root = {
    cliPath: BASE_CONFIG.keepassCliPath,
    databasePath: BASE_CONFIG.databasePath,
    entryReference: BASE_CONFIG.entryReference,
    keyfilePath: KEYFILE
  };
  for (const argv of [['-a', `Password=${TEST_SENTINELS.github}`], ['--token', TEST_SENTINELS.aws]]) {
    const result = adapter.inspectEntry({ root, operation: 'entry-metadata', argv, env: {}, cli: cli.run });
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, EXIT_CODES.policyBlock);
    noLeak(JSON.stringify(result));
  }
  const envResult = adapter.inspectEntry({
    root,
    operation: 'entry-metadata',
    argv: [],
    env: { KEEPASSXC_PASSWORD: TEST_SENTINELS.slack },
    cli: cli.run
  });
  assert.equal(envResult.ok, false);
  assert.equal(envResult.exitCode, EXIT_CODES.policyBlock);
  assert.equal(cli.calls.length, 0);
});

test('invalid config fails closed without reaching the real runner', () => {
  withSpy(() => { throw new Error('CLI MUST NOT BE CALLED'); }, (captured) => {
    const result = routeCommand(['auth', 'keepass-read'], {
      keepassRead: {
        configText: JSON.stringify({ ...BASE_CONFIG, keepassRealAdapter: 'true' }),
        keyfilePath: KEYFILE
      }
    });
    assert.equal(captured.length, 0);
    assert.equal(result.exitCode, EXIT_CODES.usageError);
    assert.match(result.stderr, /field=keepassRealAdapter/);
  });
});

test('public CLI edge builds the gate context from config-path and keyfile env', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'k2-keepass-'));
  const configPath = join(tempDir, 'config.json');
  writeFileSync(configPath, JSON.stringify(BASE_CONFIG), 'utf8');
  const savedConfigPath = process.env.NPM_PASSKEY_CONFIG_PATH;
  const savedKeyfile = process.env.NPM_PASSKEY_KEEPASS_KEYFILE;
  process.env.NPM_PASSKEY_CONFIG_PATH = configPath;
  process.env.NPM_PASSKEY_KEEPASS_KEYFILE = `${TEST_SENTINELS.openai}/${KEYFILE}`;
  const captured: CapturedCall[] = [];
  const original = childProcess.execFileSync;
  childProcess.execFileSync = ((file: string, argv: readonly string[], options: Record<string, unknown>) => {
    captured.push({ file, argv, options });
    throw new Error('CLI MUST NOT BE CALLED');
  }) as unknown as Spy;
  try {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exitCode = await runCli(['auth', 'keepass-read'], {
      writeStdout: (text) => stdout.push(text),
      writeStderr: (text) => stderr.push(text)
    });
    assert.equal(captured.length, 0);
    assert.equal(exitCode, EXIT_CODES.userActionRequired);
    assert.match(stderr.join(''), /NEEDS_USER_ACTION/);
    noLeak(stdout.join('') + stderr.join(''));
  } finally {
    childProcess.execFileSync = original;
    if (savedConfigPath === undefined) delete process.env.NPM_PASSKEY_CONFIG_PATH;
    else process.env.NPM_PASSKEY_CONFIG_PATH = savedConfigPath;
    if (savedKeyfile === undefined) delete process.env.NPM_PASSKEY_KEEPASS_KEYFILE;
    else process.env.NPM_PASSKEY_KEEPASS_KEYFILE = savedKeyfile;
    rmSync(tempDir, { recursive: true, force: true });
  }
});
