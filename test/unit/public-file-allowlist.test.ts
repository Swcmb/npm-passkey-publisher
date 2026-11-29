// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * C-16: the public-file allowlist must enumerate every tracked file. It is the
 * documented public-file boundary referenced by README; a missing entry means
 * a newly added source/test file silently falls outside that declaration.
 */

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ALLOWLIST = fileURLToPath(new URL('../../docs/public-file-allowlist.txt', import.meta.url));

function normalize(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.replace(/\r$/, '').trim())
    .filter(Boolean)
    .sort();
}

function trackedFiles(): string[] {
  const output = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' });
  return output.split('\0').filter(Boolean).sort();
}

test('C-16: public-file allowlist enumerates every tracked file', () => {
  const allowed = new Set(normalize(readFileSync(ALLOWLIST, 'utf8')));
  const tracked = trackedFiles();
  assert.ok(tracked.length > 0, 'git must report tracked files');
  const missing = tracked.filter((file) => !allowed.has(file));
  assert.deepEqual(missing, [], `allowlist missing ${missing.length} tracked file(s): ${missing.join(', ')}`);
});

test('C-16: allowlist contains no stale entries for untracked files', () => {
  const allowed = normalize(readFileSync(ALLOWLIST, 'utf8'));
  const tracked = new Set(trackedFiles());
  const stale = allowed.filter((file) => !tracked.has(file));
  assert.deepEqual(stale, [], `allowlist has ${stale.length} untracked entry/entries: ${stale.join(', ')}`);
});
