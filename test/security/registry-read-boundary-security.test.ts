// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Security guard for the Batch read-only Registry reconciliation boundary.
 *
 * Reconciling an UNKNOWN_OUTCOME must never be a back door to a write, a
 * process escape, or a network call from this module. Every effect is delegated
 * to the injected NpmProcessRunner, and the only npm argv it may build is a
 * read-only `view`. These assertions fail closed if that invariant regresses.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = readFileSync(fileURLToPath(new URL('../../src/registry-read-boundary.ts', import.meta.url)), 'utf8');

test('registry read-back source has no process, network, or file-write boundary of its own', () => {
  for (const forbidden of [
    'node:child_process',
    'spawn(',
    'execFile(',
    'execSync(',
    'fetch(',
    'writeFile',
    'appendFile',
    'unlink',
    'mkdir',
    'node:net',
    'node:http'
  ]) {
    assert.ok(!source.includes(forbidden), `unexpected boundary in registry read-back source: ${forbidden}`);
  }
});

test('registry read-back only ever builds a read-only `view` argv', () => {
  // The two read-back calls must be the only argv literals in the module.
  assert.match(source, /\['view', query\.packageName, 'dist-tags', '--json'\]/);
  assert.match(source, /\['view', `\$\{query\.packageName\}@\$\{version\}`, 'dist\.integrity', '--json'\]/);
  for (const writeToken of ["'publish'", "'unpublish'", "'approve'", "'reject'", "'dist-tag'", "'access'"]) {
    assert.ok(!source.includes(writeToken), `write argv token leaked into read-back source: ${writeToken}`);
  }
});
