// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { runTrustApplyWorkflow, runTrustRevokeWorkflow } from '../../src/trust-workflow.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import {
  IllegalTrustUseError,
  type TrustApplyRequest
} from '../../src/trust-boundaries.js';
import {
  createStrictTrustBoundary,
  FakeTrustClock
} from '../fakes/strict-trust-boundaries.js';
import { SecretBoundaryError, TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';
import {
  TRUST_ACCOUNT,
  TRUST_ENTRY,
  TRUST_PACKAGE,
  TRUST_REPOSITORY,
  TRUST_WORKFLOW
} from '../fakes/trust-workflow-fixture.js';

/**
 * T-14 security coverage: sentinel zero-occurrence in every observable
 * surface, NO persistent write token (FR-20 boundary), no invented deadline,
 * and revoke never mutating through the automated core.
 */

function applyHarness(overrides: Record<string, unknown> = {}) {
  const trust = createStrictTrustBoundary();
  const run = (request: Record<string, unknown>) => runTrustApplyWorkflow({
    packageName: TRUST_PACKAGE,
    repository: TRUST_REPOSITORY,
    workflow: TRUST_WORKFLOW,
    account: TRUST_ACCOUNT,
    trustPermission: 'stage-only',
    confirmations: { stageOnlyTrust: true },
    boundaries: { trust, clock: new FakeTrustClock() },
    ...request
  } as Parameters<typeof runTrustApplyWorkflow>[0]);
  return { trust, run, ...overrides };
}

function applyWithBoundary(boundary: ReturnType<typeof createStrictTrustBoundary>, overrides: Record<string, unknown> = {}) {
  return runTrustApplyWorkflow({
    packageName: TRUST_PACKAGE,
    repository: TRUST_REPOSITORY,
    workflow: TRUST_WORKFLOW,
    account: TRUST_ACCOUNT,
    trustPermission: 'stage-only',
    confirmations: { stageOnlyTrust: true },
    boundaries: { trust: boundary, clock: new FakeTrustClock() },
    ...overrides
  } as Parameters<typeof runTrustApplyWorkflow>[0]);
}

test('sentinel-bearing request fields are blocked BEFORE any boundary call', () => {
  for (const sentinel of Object.values(TEST_SENTINELS)) {
    const { trust, run } = applyHarness();
    for (const field of ['packageName', 'repository', 'workflow', 'account']) {
      const result = run({ [field]: sentinel });
      assert.equal(result.state, 'BLOCKED_BY_POLICY');
      assert.equal(result.exitCode, EXIT_CODES.policyBlock);
      assert.ok(result.message.includes('[REDACTED]'), 'observable surfaces must not carry the raw sentinel');
    }
    assert.equal(trust.calls.list.length, 0, 'no boundary call may observe a sentinel');
    assert.equal(trust.calls.apply.length, 0);
  }
});

test('the strict trust boundary actively throws on sentinel arguments', () => {
  const trust = createStrictTrustBoundary({ seedEntries: [TRUST_ENTRY] });
  assert.throws(
    () => trust.listTrustEntries({ packageName: TEST_SENTINELS.openai }),
    SecretBoundaryError
  );
  assert.throws(
    () => trust.applyTrust({
      packageName: TRUST_PACKAGE,
      repository: TEST_SENTINELS.github,
      workflow: TRUST_WORKFLOW,
      generatedArguments: ['trust', 'apply', TRUST_PACKAGE, TRUST_REPOSITORY, TRUST_WORKFLOW],
      verified: {
        npmVersion: '11.19.1',
        packageExists: true,
        twoFactorEnabled: true,
        writePermission: 'read-write',
        repository: TRUST_REPOSITORY,
        workflow: TRUST_WORKFLOW,
        existingEntryCount: 0,
        cliTrustSupported: true,
        siteTrustSupported: true
      }
    }),
    SecretBoundaryError
  );
});

test('NO persistent write token: successful apply sends no token-like value toward the boundary', () => {
  const { trust, run } = applyHarness();
  const result = run({});
  assert.equal(result.state, 'SUCCEEDED');
  assert.equal(trust.calls.apply.length, 1);
  const call = trust.calls.apply[0] as { request: TrustApplyRequest };
  const serialized = JSON.stringify(call.request);
  assert.ok(!/token/i.test(serialized), `no token-like field may reach the boundary: ${serialized}`);
  assert.ok(!/password|secret|credential/i.test(serialized), 'no credential-like field may reach the boundary');
  for (const arg of call.request.generatedArguments) {
    assert.ok(!/token/i.test(arg), 'generated trust arguments must never create or reference a token');
  }
  const resultSerialized = JSON.stringify(result);
  for (const sentinel of Object.values(TEST_SENTINELS)) {
    assert.ok(!resultSerialized.includes(sentinel), 'sentinel zero-occurrence in observable surfaces');
  }
});

test('NO deadline is invented or persisted by default in any apply outcome', () => {
  for (const config of [
    {},
    { applyUnavailable: true },
    { applyFailedMessage: 'fake failure' },
    { seedEntries: [TRUST_ENTRY] }
  ]) {
    const trust = createStrictTrustBoundary(config);
    const result = applyWithBoundary(trust);
    const serialized = JSON.stringify(result);
    assert.ok(!/"deadline"\s*:/.test(serialized), `no deadline key may appear in outcome ${result.state}`);
    assert.ok(!serialized.includes('days'), 'no invented first-success window may appear');
  }
});

test('automated revoke never mutates: no request shape can drive revokeTrust', () => {
  const trust = createStrictTrustBoundary({ seedEntries: [TRUST_ENTRY] });
  for (const overrides of [
    {},
    { confirmations: { revokeDestructive: true } },
    { trustPermission: 'publish' },
    { packageName: '' }
  ]) {
    const result = runTrustRevokeWorkflow({
      packageName: TRUST_PACKAGE,
      account: TRUST_ACCOUNT,
      confirmations: { revokeDestructive: true },
      boundaries: { trust, clock: new FakeTrustClock() },
      ...overrides
    } as Parameters<typeof runTrustRevokeWorkflow>[0]);
    assert.notEqual(result.state, 'SUCCEEDED', 'automated revoke can never succeed');
  }
  assert.equal(trust.revokeCallCount(), 0, 'revokeTrust is never reachable from the automated core');
});

test('the boundary rejects any flag argument, including --allow-publish', () => {
  const trust = createStrictTrustBoundary();
  const verified = {
    npmVersion: '11.19.1',
    packageExists: true,
    twoFactorEnabled: true,
    writePermission: 'read-write' as const,
    repository: TRUST_REPOSITORY,
    workflow: TRUST_WORKFLOW,
    existingEntryCount: 0,
    cliTrustSupported: true,
    siteTrustSupported: true
  };
  assert.throws(
    () => trust.applyTrust({
      packageName: TRUST_PACKAGE,
      repository: TRUST_REPOSITORY,
      workflow: TRUST_WORKFLOW,
      generatedArguments: ['trust', 'apply', TRUST_PACKAGE, TRUST_REPOSITORY, TRUST_WORKFLOW, '--allow-publish'],
      verified
    }),
    (error: unknown) => error instanceof IllegalTrustUseError && error.message.includes('--allow-publish')
  );
  assert.equal(trust.calls.apply.length, 0);
});
