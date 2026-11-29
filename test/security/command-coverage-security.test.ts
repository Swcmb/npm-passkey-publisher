// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { NO_SIDE_EFFECTS, routeCommand } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { NPM_COMMAND_CATALOG, validateNpmCommandCatalog } from '../../src/npm-exec.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';

/**
 * C-14 security coverage. Broadening command coverage must not broaden
 * capability: newly declared native npm families stay explicitly unsupported,
 * fail closed with zero side effects, never invoke a process or registry call,
 * and never echo secret-bearing argv. The catalog keeps its truthful three
 * supported read-only entries and makes no universal-coverage claim.
 */

const NEW_UNSUPPORTED: ReadonlyArray<readonly string[]> = [
  ['token', 'list'], ['token', 'create'], ['token', 'revoke'],
  ['package', 'access'], ['package', 'owner'], ['package', 'deprecate'],
  ['package', 'dist-tag'], ['package', 'unpublish'],
  ['profile', 'get'], ['profile', 'set'],
  ['2fa', 'enable'],
  ['owner', 'ls'], ['team', 'create'], ['org', 'members', 'ls'],
  ['view', 'dist-tags']
];

test('C-14: unsupported shapes never perform a side effect', () => {
  for (const args of NEW_UNSUPPORTED) {
    const result = routeCommand(args, NO_SIDE_EFFECTS);
    assert.equal(result.exitCode, EXIT_CODES.userActionRequired, args.join(' '));
    assert.equal(result.stdout.includes('UNSUPPORTED'), true, args.join(' '));
    assert.equal(result.stderr, '', args.join(' '));
  }
});

test('C-14: secret-bearing argv is redacted and never echoed for new shapes', () => {
  for (const sentinel of Object.values(TEST_SENTINELS)) {
    for (const args of NEW_UNSUPPORTED) {
      const result = routeCommand([...args, sentinel], NO_SIDE_EFFECTS);
      assert.ok(!(result.stdout + result.stderr).includes(sentinel), `leak for ${args.join(' ')}`);
      assert.ok(result.exitCode === EXIT_CODES.userActionRequired || result.exitCode === EXIT_CODES.usageError);
    }
  }
});

test('C-14: command source has no process, network, or registry-write surface', () => {
  const source = readFileSync(new URL('../../src/commands.ts', import.meta.url), 'utf8');
  for (const forbidden of ['spawn(', 'execFile(', 'fetch(', 'http.request', 'https.request']) {
    assert.ok(!source.includes(forbidden), `command router must not contain ${forbidden}`);
  }
});

test('C-14: catalog keeps exactly three supported read-only entries and no universal claim', () => {
  const supported = NPM_COMMAND_CATALOG.filter((entry) => entry.status === 'supported');
  assert.deepEqual(supported.map((entry) => entry.id), ['npm-version', 'npm-view-version', 'npm-whoami']);
  for (const entry of supported) {
    assert.equal(entry.riskClass, 'read-only');
    assert.equal(entry.contractTestStatus, 'contract-tested');
  }
  assert.deepEqual(validateNpmCommandCatalog(), []);
  const source = readFileSync(new URL('../../src/npm-exec.ts', import.meta.url), 'utf8');
  assert.match(source, /no universal-coverage claim/i);
  assert.doesNotMatch(source, /universal (?:npm )?command coverage/i);
  assert.doesNotMatch(source, /all npm commands/i);
});

test('C-14: destructive/state-changing native families are never promoted', () => {
  for (const id of ['npm-token', 'npm-publish', 'npm-unpublish', 'npm-deprecate', 'npm-dist-tag', 'npm-access', 'npm-owner', 'npm-team', 'npm-profile', 'npm-2fa']) {
    const entry = NPM_COMMAND_CATALOG.find((candidate) => candidate.id === id);
    assert.ok(entry, id);
    assert.equal(entry.status, 'unsupported', id);
    assert.equal(entry.contractTestStatus, 'not-applicable-unsupported', id);
  }
});
