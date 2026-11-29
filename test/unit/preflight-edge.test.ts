// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { createNativePackExecutor, isShellSafePath, type NpmSpawnFunction } from '../../src/preflight-edge.js';

interface RecordedSpawn {
  exe: string;
  args: readonly string[];
  cwd: string;
}

function recordingSpawn(): { spawns: RecordedSpawn[]; spawn: NpmSpawnFunction } {
  const spawns: RecordedSpawn[] = [];
  const spawn: NpmSpawnFunction = (exe, args, cwd) => {
    spawns.push({ exe, args, cwd });
    return { ok: true, stdout: '[]', stderr: '' };
  };
  return { spawns, spawn };
}

test('isShellSafePath rejects cmd.exe metacharacters and NUL', () => {
  for (const bad of ['C:\\tmp\\pkg & calc', 'C:\\tmp|x', 'a"b', 'a^b', '%PATH%', 'a<b', 'a>b', 'a!b', 'a\0b', '']) {
    assert.equal(isShellSafePath(bad), false, `expected rejection for ${JSON.stringify(bad)}`);
  }
  assert.equal(isShellSafePath('C:\\tmp dir\\pkg'), true);
  assert.equal(isShellSafePath('/home/user/pkg'), true);
});

test('isShellSafePath rejects control characters (newline, tab, CR, DEL)', () => {
  for (const bad of ['C:\\tmp\\pkg\nwhoami', 'C:\\tmp\\pkg\t&calc', 'C:\\tmp\r\ncalc', 'a\x7fb']) {
    assert.equal(isShellSafePath(bad), false, `expected rejection for ${JSON.stringify(bad)}`);
  }
});

test('Important-1: shell metacharacters in packageDir or artifactDir are rejected before ANY child spawn', () => {
  const { spawns, spawn } = recordingSpawn();
  const exec = createNativePackExecutor({ spawnImpl: spawn });

  assert.throws(() => exec.dryRun('C:\\tmp\\pkg & calc'), /SHELL-UNSAFE PATH/);
  assert.equal(spawns.length, 0, 'no child process may start for a shell-unsafe packageDir');

  assert.throws(() => exec.pack('C:\\tmp\\pkg', 'C:\\tmp\\out | rm -rf', 'x.tgz'), /SHELL-UNSAFE PATH/);
  assert.equal(spawns.length, 0, 'no child process may start for a shell-unsafe artifactDir');

  assert.throws(() => exec.pack('C:\\tmp\\pkg', 'C:\\tmp\\out"dir', 'x.tgz'), /SHELL-UNSAFE PATH/);
  assert.equal(spawns.length, 0);
});

test('Important-1: safe artifactDir containing spaces reaches spawn exactly once, quoted and unmodified', () => {
  const { spawns, spawn } = recordingSpawn();
  const exec = createNativePackExecutor({ spawnImpl: spawn });
  const artifactDir = 'C:\\tmp out dir';
  exec.pack('C:\\tmp\\pkg', artifactDir, 'x-1.0.0.tgz');
  assert.equal(spawns.length, 1);
  const args = spawns[0]?.args ?? [];
  // Quoting is only applied when Node spawns through cmd.exe on Windows.
  const expected = process.platform === 'win32' ? `"${artifactDir}"` : artifactDir;
  assert.ok(args.includes(expected), `expected artifactDir ${JSON.stringify(expected)} in ${JSON.stringify(args)}`);
  assert.ok(!args.some((arg) => arg.includes(' & ') || arg.includes('|')), 'no shell metacharacter may reach the command line');
});
