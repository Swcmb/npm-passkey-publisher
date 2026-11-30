// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import childProcess from 'node:child_process';
import { createRealKeepassCliRunner } from '../../src/keepass-real-cli.js';
import type { KeepassCliCall } from '../../src/keepass-adapter.js';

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
  const spy = ((file: string, argv: readonly string[], options: Record<string, unknown>) => {
    captured.push({ file, argv, options });
    return impl(file, argv, options);
  }) as unknown as Spy;
  childProcess.execFileSync = spy;
  try {
    return body(captured);
  } finally {
    childProcess.execFileSync = original;
  }
}

const CALL: KeepassCliCall = {
  cliPath: 'C:\\Program Files\\KeePassXC\\keepassxc-cli.exe',
  argv: ['show', '-k', 'C:\\keys\\publisher.keyfile', '--no-password', 'C:\\vault\\passwords.kdbx', 'npm/publisher'],
  env: {}
};

test('real runner passes an exact argv array, no shell and exactly the adapter env', () => {
  withSpy(() => 'KeePassXC 2.7.6\n', (captured) => {
    const result = createRealKeepassCliRunner()(CALL);
    assert.equal(captured.length, 1);
    const call = captured[0];
    assert.ok(call);
    assert.equal(call.file, CALL.cliPath);
    assert.deepEqual(call.argv, ['show', '-k', 'C:\\keys\\publisher.keyfile', '--no-password', 'C:\\vault\\passwords.kdbx', 'npm/publisher']);
    assert.deepEqual(call.options.env, {});
    assert.equal(call.options.encoding, 'utf8');
    assert.equal(call.options.timeout, 5000);
    assert.equal(call.options.windowsHide, true);
    assert.equal(Object.hasOwn(call.options, 'shell'), false);
    assert.equal(Object.hasOwn(call.options, 'input'), false);
    assert.deepEqual(result, { stdout: 'KeePassXC 2.7.6\n', exitCode: 0 });
  });
});

test('real runner forwards only the supplied env object, never extra flags', () => {
  withSpy(() => 'ok', (captured) => {
    createRealKeepassCliRunner()({ cliPath: CALL.cliPath, argv: ['--version'], env: { K2_PROBE: 'yes' } });
    const call = captured[0];
    assert.ok(call);
    assert.deepEqual(call.options.env, { K2_PROBE: 'yes' });
    assert.equal(Object.hasOwn(call.options.env as object, 'keepassRealAdapter'), false);
    assert.equal(Object.hasOwn(call.options.env as object, 'NPM_PASSKEY_KEEPASS_KEYFILE'), false);
  });
});

test('real runner redacts secret-shaped stdout', () => {
  withSpy(() => 'token=ghp_abcdefghijklmnopqrstuvwxyz\n', () => {
    const result = createRealKeepassCliRunner()(CALL);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, 'token=[REDACTED]\n');
    assert.ok(!JSON.stringify(result).includes('ghp_abcdefghijklmnopqrstuvwxyz'));
  });
});

test('real runner captures stdout, stderr and status from a failed exec and discards the raw error', () => {
  const failure = Object.assign(new Error('spawn keepassxc-cli ENOENT ghp_abcdefghijklmnopqrstuvwxyz'), {
    stdout: 'partial=sk-abcdefghijklmnopqrstuvwxyz\n',
    stderr: 'error=AKIAIOSFODNN7EXAMPLE\n',
    status: 7
  });
  withSpy(() => { throw failure; }, () => {
    const result = createRealKeepassCliRunner()(CALL);
    assert.equal(result.exitCode, 7);
    assert.equal(result.stdout, 'partial=[REDACTED]\n');
    assert.equal(result.stderr, 'error=[REDACTED]\n');
    assert.ok(!JSON.stringify(result).includes('ENOENT'));
    assert.ok(!JSON.stringify(result).includes('ghp_abcdefghijklmnopqrstuvwxyz'));
  });
});

test('real runner fails closed with exit 1 when no structured status is available', () => {
  withSpy(() => { throw new Error('ghp_abcdefghijklmnopqrstuvwxyz'); }, () => {
    const result = createRealKeepassCliRunner()(CALL);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, undefined);
    assert.equal(result.stderr, undefined);
    assert.ok(!JSON.stringify(result).includes('ghp_abcdefghijklmnopqrstuvwxyz'));
  });
});
