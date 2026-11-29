// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * C-14 e2e coverage over the spawned public CLI. Newly declared native npm
 * command families are visibly present in help but fail closed with exit 4 and
 * an UNSUPPORTED message — no process, registry call, or write is performed.
 */

const CLI_PATH = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
const ROOT = fileURLToPath(new URL('../..', import.meta.url));

function runCli(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, ['--import', 'tsx', CLI_PATH, ...args], {
    cwd: ROOT,
    encoding: 'utf8'
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const NEW_UNSUPPORTED: ReadonlyArray<readonly string[]> = [
  ['token', 'list'], ['token', 'create'], ['token', 'revoke'],
  ['package', 'access'], ['package', 'owner'], ['package', 'deprecate'],
  ['package', 'dist-tag'], ['package', 'unpublish'],
  ['profile', 'get'], ['profile', 'set'],
  ['2fa', 'enable'],
  ['owner', 'ls'], ['team', 'create'], ['org', 'members', 'ls'],
  ['view', 'dist-tags']
];

test('help exposes every newly covered native npm family as unsupported', () => {
  const help = runCli(['--help']);
  assert.equal(help.status, 0);
  assert.equal(help.stderr, '');
  for (const args of NEW_UNSUPPORTED) {
    assert.match(help.stdout, new RegExp(`^- ${args.join(' ')} \\[unsupported\\]$`, 'm'), args.join(' '));
  }
});

test('each newly covered command exits 4 with UNSUPPORTED and no stderr through the real CLI', () => {
  for (const args of NEW_UNSUPPORTED) {
    const result = runCli([...args]);
    assert.equal(result.status, 4, args.join(' '));
    assert.match(result.stdout, /UNSUPPORTED: .* is planned but not implemented/, args.join(' '));
    assert.equal(result.stderr, '', args.join(' '));
  }
});

test('a secret-bearing argument on an unsupported command never leaks through the real CLI', () => {
  const sentinel = 'github_pat_c14neverecho123456';
  for (const args of [['token', 'create'], ['profile', 'set'], ['2fa', 'enable']]) {
    const result = runCli([...args, sentinel]);
    assert.ok(!(result.stdout + result.stderr).includes(sentinel), args.join(' '));
    assert.ok(result.status === 4 || result.status === 2, args.join(' '));
  }
});
