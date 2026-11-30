// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Integration-tested (real local CLI/KDBX) — opt-in, isolated real reads.
 *
 * Evidence tier: the adapter's `verification` field is the evidence source for
 * every result below and `note` records the read mode. The adapter has no
 * dedicated timestamp field, so the node:test run is the observation time.
 * These tests prove a real local keepassxc-cli keyfile-only read against an
 * isolated KDBX; they do NOT claim Registry/OIDC/remote-service verification.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import {
  createKeepassAdapter,
  type KeepassCliRunner,
  type KeepassRequest,
  type KeepassResult,
  type KeepassResultUnion
} from '../../src/keepass-adapter.js';
import { createRealKeepassCliRunner } from '../../src/keepass-real-cli.js';

const RESOURCE_DIR = process.env.KPEX_TEST_RESOURCE_DIR ?? 'D:/npm-passkey-test-resources';
const CLI_PATH = 'keepassxc-cli';
const DATABASE_PATH = join(RESOURCE_DIR, 'npm-passkey-test.kdbx');
const KEYFILE_PATH = join(RESOURCE_DIR, 'test-db.keyfile');
const WRONG_KEYFILE_PATH = join(RESOURCE_DIR, 'wrong-db.keyfile');
const ENTRY_REFERENCE = 'npm-test-placeholder';
const USERNAME = 'test-user';
const URL = 'https://registry.npmjs.org';

/** Existence-only CLI probe: no external process is executed at collection time. */
function cliOnPath(name: string): boolean {
  const candidates = name.endsWith('.exe') ? [name] : [name, `${name}.exe`];
  return (process.env.PATH ?? '')
    .split(delimiter)
    .filter(Boolean)
    .some((dir) => candidates.some((candidate) => existsSync(join(dir, candidate))));
}

const RESOURCES_PRESENT =
  existsSync(DATABASE_PATH) && existsSync(KEYFILE_PATH) && cliOnPath(CLI_PATH);
const SKIP_OPTION = RESOURCES_PRESENT ? false : 'real local CLI/KDBX resources are not present';

const ADAPTER = createKeepassAdapter({ verification: 'user-authorized-manual-gate' });

function realRequest(overrides: Partial<KeepassRequest> = {}): KeepassRequest {
  return {
    root: {
      cliPath: CLI_PATH,
      databasePath: DATABASE_PATH,
      entryReference: ENTRY_REFERENCE,
      keyfilePath: KEYFILE_PATH
    },
    operation: 'entry-metadata',
    cli: createRealKeepassCliRunner(),
    ...overrides
  };
}

/** Assert the local evidence fields actually returned by the adapter (no service labels). */
function assertLocalEvidence(result: KeepassResultUnion): asserts result is KeepassResult {
  assert.ok(result.ok, result.ok ? '' : result.error);
  assert.equal(result.verification, 'user-authorized-manual-gate');
  assert.equal(result.manualGate, 'PENDING');
  assert.equal(result.readOnly, true);
  assert.equal(result.passkeyUse, 'disabled');
  assert.equal(result.unverified, false);
  assert.equal(typeof result.note, 'string');
  assert.ok(result.note.length > 0, 'evidence note must be present');
}

test('Integration-tested (real local CLI/KDBX): version detects the real keepassxc-cli', { skip: SKIP_OPTION }, () => {
  const result = ADAPTER.inspectEntry(realRequest({ operation: 'version' }));

  assertLocalEvidence(result);
  assert.equal(result.operation, 'version');
  assert.equal(result.exitCode, 0);
  assert.ok(result.stdout.some((line) => /keepassxc-cli \d/.test(line)), result.stdout.join(' | '));
  assert.ok(result.stdout.some((line) => /2\.8\.0/.test(line)), result.stdout.join(' | '));
});

test('Integration-tested (real local CLI/KDBX): keyfile-only summary unlocks the isolated KDBX', { skip: SKIP_OPTION }, () => {
  const result = ADAPTER.inspectEntry(realRequest());

  assertLocalEvidence(result);
  assert.equal(result.operation, 'entry-metadata');
  assert.equal(result.exitCode, 0);
  assert.ok(result.stdout.includes(`UserName: ${USERNAME}`), result.stdout.join(' | '));
  assert.ok(result.stdout.includes(`URL: ${URL}`), result.stdout.join(' | '));

  // The only Password line is the CLI's PROTECTED marker; the adapter denylist
  // prevents a `-a Password` plaintext read, so no plaintext can reach the result.
  assert.deepEqual(result.stdout.filter((line) => /^Password:/i.test(line)), ['Password: PROTECTED']);
});

test('Integration-tested (real local CLI/KDBX): approved field reads return UserName and URL values', { skip: SKIP_OPTION }, () => {
  const username = ADAPTER.inspectEntry(realRequest({ attribute: 'Username' }));
  assertLocalEvidence(username);
  assert.deepEqual(username.stdout, [USERNAME]);

  const url = ADAPTER.inspectEntry(realRequest({ attribute: 'URL' }));
  assertLocalEvidence(url);
  assert.deepEqual(url.stdout, [URL]);

  // The adapter emits one `-a` per call; exercise the documented combined
  // `-a UserName -a URL` shape directly through the K2 real CLI boundary.
  const combined = createRealKeepassCliRunner()({
    cliPath: CLI_PATH,
    argv: ['show', '-k', KEYFILE_PATH, '--no-password', '-a', 'UserName', '-a', 'URL', DATABASE_PATH, ENTRY_REFERENCE],
    env: {}
  });
  assert.equal(combined.exitCode, 0);
  assert.deepEqual(
    (combined.stdout ?? '').trim().split(/\r?\n/),
    [USERNAME, URL]
  );
});

test('Integration-tested (real local CLI/KDBX): a missing entry fails closed', { skip: SKIP_OPTION }, () => {
  const result = ADAPTER.inspectEntry(realRequest({
    root: {
      cliPath: CLI_PATH,
      databasePath: DATABASE_PATH,
      entryReference: 'npm-test-placeholder-does-not-exist',
      keyfilePath: KEYFILE_PATH
    }
  }));

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, 1);
    assert.equal(result.operation, 'entry-metadata');
    assert.ok(result.error.length > 0);
    assert.ok(!('stdout' in result), 'a failed read must not expose stdout');
  }
});

test('Integration-tested (real local CLI/KDBX): a wrong keyfile fails closed', { skip: SKIP_OPTION }, () => {
  assert.equal(existsSync(WRONG_KEYFILE_PATH), false, 'negative fixture must not exist');
  const result = ADAPTER.inspectEntry(realRequest({
    root: {
      cliPath: CLI_PATH,
      databasePath: DATABASE_PATH,
      entryReference: ENTRY_REFERENCE,
      keyfilePath: WRONG_KEYFILE_PATH
    }
  }));

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, 1);
    assert.equal(result.operation, 'entry-metadata');
    assert.ok(result.error.length > 0);
    assert.ok(!('stdout' in result), 'a failed unlock must not expose stdout');
  }
});

test('Integration-tested (real local CLI/KDBX): protected attribute reads are policy-blocked before any CLI call', { skip: SKIP_OPTION }, () => {
  for (const attribute of ['Password', 'PASSWORD', 'password']) {
    const realRunner = createRealKeepassCliRunner();
    let calls = 0;
    const countedRunner: KeepassCliRunner = (call) => {
      calls += 1;
      return realRunner(call);
    };

    const result = ADAPTER.inspectEntry(realRequest({
      operation: 'protected-attribute',
      attribute,
      cli: countedRunner
    }));

    assert.equal(result.ok, false, attribute);
    if (!result.ok) {
      assert.equal(result.exitCode, 3, attribute);
      assert.match(result.error, /protected attribute/i);
      assert.ok(!('stdout' in result), 'a blocked read must not expose stdout');
      assert.ok(!JSON.stringify(result).includes(USERNAME), 'no field values in a blocked result');
    }
    assert.equal(calls, 0, `${attribute}: denylist must block before any real CLI invocation`);
  }
});
