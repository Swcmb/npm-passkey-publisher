// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  WRITE_APPROVAL_ENV,
  approvalSummary,
  approvalFromEnv,
  createApprovedArgvProvider,
  parseWriteApproval
} from '../../src/write-argv-approval.js';
import type { WriteArgvRequest } from '../../src/human-gated-executor.js';

function request(overrides: Partial<WriteArgvRequest> = {}): WriteArgvRequest {
  return {
    runId: 'run-1',
    operationId: 'op-1',
    catalogId: 'npm-stage-approve',
    packageName: '@scope/pkg',
    attempt: 1,
    ...overrides
  };
}

function docJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 1,
    writes: {
      'op-1': { catalogId: 'npm-stage-approve', package: '@scope/pkg', argv: ['stage', 'approve', 'st-1234'] }
    },
    ...overrides
  });
}

test('a valid document parses and is frozen', () => {
  const doc = parseWriteApproval(docJson());
  assert.ok(doc !== undefined);
  assert.equal(doc.version, 1);
  assert.equal(Object.isFrozen(doc), true);
  assert.equal(Object.isFrozen(doc!.writes), true);
});

test('provider returns exact argv only on full identity match', () => {
  const provider = createApprovedArgvProvider(parseWriteApproval(docJson()));
  assert.ok(provider !== undefined);
  assert.deepEqual(provider!(request()), ['stage', 'approve', 'st-1234']);
  assert.equal(provider!(request({ operationId: 'op-other' })), undefined);
  assert.equal(provider!(request({ catalogId: 'npm-publish' })), undefined);
  assert.equal(provider!(request({ packageName: '@scope/other' })), undefined);
  assert.equal(provider!(request({ packageName: undefined })), undefined);
});

test('provider is undefined when no document is supplied', () => {
  assert.equal(createApprovedArgvProvider(undefined), undefined);
});

test('provider never resolves inherited/prototype keys as approved writes', () => {
  const provider = createApprovedArgvProvider(parseWriteApproval(docJson()))!;
  for (const operationId of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
    assert.equal(provider(request({ operationId })), undefined, `${operationId} must not resolve`);
  }
});

test('returned argv is a frozen copy', () => {
  const provider = createApprovedArgvProvider(parseWriteApproval(docJson()))!;
  const argv = provider(request())!;
  assert.equal(Object.isFrozen(argv), true);
});

test('rejects: non-1 version, empty writes, non-object writes', () => {
  assert.equal(parseWriteApproval(JSON.stringify({ version: 1, writes: {} })), undefined);
  assert.equal(parseWriteApproval(JSON.stringify({ version: 2, writes: { a: {} } })), undefined);
  assert.equal(parseWriteApproval(JSON.stringify({ version: 1, writes: [] })), undefined);
  assert.equal(parseWriteApproval(''), undefined);
  assert.equal(parseWriteApproval('{bad json'), undefined);
});

test('rejects secret sentinels anywhere in the document', () => {
  assert.equal(parseWriteApproval(JSON.stringify({
    version: 1,
    writes: { 'ghp_abcdefghijklmnopqrstuvwxyz': { catalogId: 'npm-publish', argv: ['publish'] } }
  })), undefined, 'secret in operation id');
  assert.equal(parseWriteApproval(JSON.stringify({
    version: 1,
    writes: { 'op-1': { catalogId: 'npm-publish', argv: ['publish', 'ghp_abcdefghijklmnopqrstuvwxyz'] } }
  })), undefined, 'secret in argv value');
});

test('rejects secret-bearing flags and newline/NUL injection', () => {
  for (const flag of ['--token', '--password', '--auth-token', '--api-key=abc', '--otp']) {
    assert.equal(parseWriteApproval(JSON.stringify({
      version: 1,
      writes: { 'op-1': { catalogId: 'npm-publish', argv: ['publish', flag] } }
    })), undefined, `secret flag ${flag} must be rejected`);
  }
  assert.equal(parseWriteApproval(JSON.stringify({
    version: 1,
    writes: { 'op-1': { catalogId: 'npm-publish', argv: ['publish', 'ok\nrm -rf /'] } }
  })), undefined);
  assert.equal(parseWriteApproval(JSON.stringify({
    version: 1,
    writes: { 'op-1': { catalogId: 'npm-publish', argv: ['publish\0'] } }
  })), undefined);
});

test('rejects malformed entries and catalog/package mismatch shapes', () => {
  assert.equal(parseWriteApproval(JSON.stringify({
    version: 1,
    writes: { 'op-1': { catalogId: 'npm-publish', argv: [] } }
  })), undefined, 'empty argv');
  assert.equal(parseWriteApproval(JSON.stringify({
    version: 1,
    writes: { 'op-1': { catalogId: 'not a catalog id!', argv: ['publish'] } }
  })), undefined, 'bad catalog id');
  assert.equal(parseWriteApproval(JSON.stringify({
    version: 1,
    writes: { 'op-1': { catalogId: 'npm-publish', package: 'bad pkg name', argv: ['publish'] } }
  })), undefined, 'bad package name');
});

test('approvalFromEnv reads the explicit env boundary', () => {
  assert.equal(approvalFromEnv({}), undefined);
  assert.equal(approvalFromEnv({ [WRITE_APPROVAL_ENV]: docJson() }) !== undefined, true);
  assert.equal(approvalFromEnv({ [WRITE_APPROVAL_ENV]: 'garbage' }), undefined);
});

test('approvalSummary never echoes argv content', () => {
  const summary = approvalSummary(parseWriteApproval(docJson()));
  assert.match(summary, /version=1 operations=1/);
  assert.equal(summary.includes('st-1234'), false);
  assert.match(approvalSummary(undefined), /absent/);
});
