// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createReadOnlyTrustBoundary } from '../../src/trust-read-adapter.js';
import type { NpmProcessResult, NpmProcessRunner } from '../../src/npm-exec.js';

const ENTRY = Object.freeze({
  packageName: 'pkg',
  repository: 'owner/repo',
  workflow: 'publish.yml',
  entryId: 'fd179543-dcfc-496e-843c-d56d7998105b'
});

function runner(result: NpmProcessResult, calls: string[][] = []): NpmProcessRunner {
  return (args) => { calls.push([...args]); return result; };
}

test('disabled adapter: every read call is unavailable', () => {
  const boundary = createReadOnlyTrustBoundary({
    runner: runner({ exitCode: 0, stdout: '[]' })
  });
  assert.throws(() => boundary.listTrustEntries({ packageName: 'pkg' }), /explicit opt-in required/);
  assert.throws(() => boundary.npmVersion(), /explicit opt-in required/);
});

test('read-only discovery returns injected parsed entries, argv is scoped to trust list --json', () => {
  const calls: string[][] = [];
  const boundary = createReadOnlyTrustBoundary({
    enabled: true,
    runner: runner({ exitCode: 0, stdout: JSON.stringify([ENTRY]) }, calls),
    parseListResponse: () => [ENTRY]
  });
  const entries = boundary.listTrustEntries({ packageName: 'pkg' });
  assert.deepEqual([...entries], [ENTRY]);
  assert.deepEqual(calls[0], ['trust', 'list', 'pkg', '--json']);
});

test('default parser handles the observed npm shape; malformed shapes fail closed', () => {
  // Real npm 11.19.1 response shape, captured from a logged-in session.
  const real = [{
    id: 'fd179543-dcfc-496e-843c-d56d7998105b',
    type: 'github',
    file: 'stage-publish-oidc.yml',
    repository: 'Swcmb/npm-passkey-publisher-test',
    permissions: ['createStagedPackage']
  }];
  const boundary = createReadOnlyTrustBoundary({
    enabled: true,
    runner: runner({ exitCode: 0, stdout: JSON.stringify(real) })
  });
  const entries = boundary.listTrustEntries({ packageName: 'pkg' });
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.entryId, real[0]?.id);
  assert.equal(boundary.verifyTrust({ packageName: 'pkg' }).shapeValid, true);

  // An entry missing the real schema's required fields is refused, not guessed.
  const malformed = createReadOnlyTrustBoundary({
    enabled: true,
    runner: runner({ exitCode: 0, stdout: JSON.stringify([ENTRY]) })
  });
  assert.throws(() => malformed.listTrustEntries({ packageName: 'pkg' }), /id was missing|trust entry/);
});

test('non-zero exit and malformed JSON are unavailable', () => {
  const failing = createReadOnlyTrustBoundary({
    enabled: true,
    runner: runner({ exitCode: 1, stdout: '{"error":"E401"}' }),
    parseListResponse: () => [ENTRY]
  });
  assert.throws(() => failing.listTrustEntries({ packageName: 'pkg' }), /exited 1/);
  const malformed = createReadOnlyTrustBoundary({
    enabled: true,
    runner: runner({ exitCode: 0, stdout: 'not json' }),
    parseListResponse: () => [ENTRY]
  });
  assert.throws(() => malformed.listTrustEntries({ packageName: 'pkg' }), /not valid JSON/);
});

test('secret-bearing package name is rejected before a process call', () => {
  let calls = 0;
  const boundary = createReadOnlyTrustBoundary({
    enabled: true,
    runner: () => { calls += 1; return { exitCode: 0, stdout: '[]' }; },
    parseListResponse: () => []
  });
  assert.throws(() => boundary.listTrustEntries({ packageName: 'ghp_secrettoken123' }), /invalid or secret-bearing package name/);
  assert.equal(calls, 0);
});

test('secret-bearing env is rejected before any process call', () => {
  let calls = 0;
  const boundary = createReadOnlyTrustBoundary({
    enabled: true,
    runner: () => { calls += 1; return { exitCode: 0, stdout: '[]' }; },
    parseListResponse: () => [],
    env: { NPM_TOKEN: 'ghp_secrettoken123' }
  });
  assert.throws(() => boundary.listTrustEntries({ packageName: 'pkg' }), /secret-bearing env/);
  assert.throws(() => boundary.npmVersion(), /secret-bearing env/);
  assert.equal(calls, 0);
});

test('FR-19: applyTrust and revokeTrust are always unreachable', () => {
  let calls = 0;
  const boundary = createReadOnlyTrustBoundary({
    enabled: true,
    runner: () => { calls += 1; return { exitCode: 0, stdout: '[]' }; }
  });
  const request = {} as never;
  assert.throws(() => boundary.applyTrust(request), /unreachable|manual auth challenge gate/);
  assert.throws(() => boundary.revokeTrust(request), /MUST NOT revoke|manual gate only/);
  assert.equal(calls, 0);
});

test('source has no write command and no UIA automation', () => {
  const src = readFileSync('src/trust-read-adapter.ts', 'utf8');
  const code = src.split('\n').filter((line) => !line.trimStart().startsWith('*') && !line.trimStart().startsWith('//')).join('\n');
  for (const forbidden of ['trust github', 'trust revoke', 'UiaDriver', 'windows-ui-automation-adapter', '--allow-publish', 'child_process', 'fetch(']) {
    assert.equal(code.includes(forbidden), false, `source must not contain ${forbidden}`);
  }
  assert.match(code, /trust', 'list/);
});
