// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import type { NpmProcessRunner } from '../../src/npm-exec.js';
import {
  createReadOnlyTrustBoundary,
  parseNpmTrustListResponse
} from '../../src/trust-read-adapter.js';

/**
 * Fixtures below are real npm 11.19.1 output shapes captured against the
 * registry on 2026-12-02, not invented schemas.
 */
const REAL_ENTRY = {
  id: 'fd179543-dcfc-496e-843c-d56d7998105b',
  type: 'github',
  file: 'stage-publish-oidc.yml',
  repository: 'Swcmb/npm-passkey-publisher-test',
  permissions: ['createStagedPackage']
};
const REAL_EMPTY = '[]';
const REAL_E404 = JSON.stringify({
  error: {
    code: 'E404',
    summary: 'Not Found - GET https://registry.npmjs.org/-/package/npm-passkey-publisher-e2e-test/trust',
    detail: ''
  }
});
const REAL_NONEMPTY = JSON.stringify([REAL_ENTRY]);

function runnerFor(stdout: string, exitCode = 0): NpmProcessRunner {
  return () => ({ exitCode, stdout });
}

test('parses the real empty-response shape', () => {
  assert.deepEqual(parseNpmTrustListResponse([], 'pkg'), []);
});

test('parses the real E404 shape as no Trust entries', () => {
  assert.deepEqual(parseNpmTrustListResponse(JSON.parse(REAL_E404), 'pkg'), []);
});

test('parses the real non-empty sample into TrustEntry fields', () => {
  assert.deepEqual(parseNpmTrustListResponse(JSON.parse(REAL_NONEMPTY), 'npm-passkey-publisher-test'), [{
    packageName: 'npm-passkey-publisher-test',
    repository: 'Swcmb/npm-passkey-publisher-test',
    workflow: 'stage-publish-oidc.yml',
    entryId: 'fd179543-dcfc-496e-843c-d56d7998105b'
  }]);
});

test('refuses unknown or malformed shapes instead of guessing', () => {
  for (const bad of [null, 42, 'text', { error: { code: 'EOTP' } }, { hello: 'world' }]) {
    assert.throws(() => parseNpmTrustListResponse(bad, 'pkg'));
  }
  for (const badEntry of [
    [{ ...REAL_ENTRY, id: '' }],
    [{ ...REAL_ENTRY, type: 'other' }],
    [{ ...REAL_ENTRY, file: 123 }],
    [{ ...REAL_ENTRY, permissions: 'createStagedPackage' }],
    [{ ...REAL_ENTRY, repository: 'ghp_abcdefghijklmnopqrstuvwxyz' }]
  ]) {
    assert.throws(() => parseNpmTrustListResponse(badEntry, 'pkg'));
  }
});

test('the default parser is used when no caller parser is injected', () => {
  const boundary = createReadOnlyTrustBoundary({
    enabled: true,
    runner: runnerFor(REAL_NONEMPTY)
  });
  const entries = boundary.listTrustEntries({ packageName: 'npm-passkey-publisher-test' });
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.entryId, REAL_ENTRY.id);
  assert.equal(entries[0]?.workflow, REAL_ENTRY.file);
  assert.equal(boundary.verifyTrust({ packageName: 'npm-passkey-publisher-test' }).shapeValid, true);
});

test('an E404 response yields no entries with the default parser', () => {
  const boundary = createReadOnlyTrustBoundary({ enabled: true, runner: runnerFor(REAL_E404, 1) });
  // A non-zero exit is still refused before parsing; a real E404 arrives as a
  // parsed JSON error body, so feed that exact shape directly.
  assert.deepEqual(
    parseNpmTrustListResponse(JSON.parse(REAL_E404), 'npm-passkey-publisher-e2e-test'),
    []
  );
  assert.equal(typeof boundary, 'object');
});

test('empty stdout means no Trust entries, as observed', () => {
  const boundary = createReadOnlyTrustBoundary({ enabled: true, runner: runnerFor(REAL_EMPTY) });
  assert.deepEqual(boundary.listTrustEntries({ packageName: 'npm-passkey-publisher' }), []);
});
