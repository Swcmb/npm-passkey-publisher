// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  runTrustApplyWorkflow,
  runTrustListWorkflow,
  runTrustRevokeWorkflow,
  runTrustVerifyWorkflow,
  type TrustApplyWorkflowRequest,
  type TrustListWorkflowRequest,
  type TrustRevokeWorkflowRequest,
  type TrustVerifyWorkflowRequest
} from '../../src/trust-workflow.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import {
  createStrictTrustBoundary,
  FakeTrustClock,
  type StrictTrustBoundary,
  type StrictTrustBoundaryConfig
} from '../fakes/strict-trust-boundaries.js';
import {
  TRUST_ACCOUNT,
  TRUST_DEADLINE_EVIDENCE,
  TRUST_ENTRY,
  TRUST_PACKAGE,
  TRUST_REPOSITORY,
  TRUST_UNPROVEN_DEADLINE_EVIDENCE,
  TRUST_WORKFLOW
} from '../fakes/trust-workflow-fixture.js';

interface TrustHarness {
  trust: StrictTrustBoundary;
  clock: FakeTrustClock;
  apply(request?: Partial<TrustApplyWorkflowRequest>): ReturnType<typeof runTrustApplyWorkflow>;
  revoke(request?: Partial<TrustRevokeWorkflowRequest>): ReturnType<typeof runTrustRevokeWorkflow>;
  list(request?: Partial<TrustListWorkflowRequest>): ReturnType<typeof runTrustListWorkflow>;
  verify(request?: Partial<TrustVerifyWorkflowRequest>): ReturnType<typeof runTrustVerifyWorkflow>;
}

function buildHarness(config: StrictTrustBoundaryConfig = {}): TrustHarness {
  const trust = createStrictTrustBoundary(config);
  const clock = new FakeTrustClock();
  const boundaries = { trust, clock };
  return {
    trust,
    clock,
    apply(request: Partial<TrustApplyWorkflowRequest> = {}) {
      return runTrustApplyWorkflow({
        packageName: TRUST_PACKAGE,
        repository: TRUST_REPOSITORY,
        workflow: TRUST_WORKFLOW,
        account: TRUST_ACCOUNT,
        trustPermission: 'stage-only',
        confirmations: { stageOnlyTrust: true },
        boundaries,
        ...request
      });
    },
    revoke(request: Partial<TrustRevokeWorkflowRequest> = {}) {
      return runTrustRevokeWorkflow({
        packageName: TRUST_PACKAGE,
        account: TRUST_ACCOUNT,
        confirmations: { revokeDestructive: true },
        boundaries,
        ...request
      });
    },
    list(request: Partial<TrustListWorkflowRequest> = {}) {
      return runTrustListWorkflow({
        account: TRUST_ACCOUNT,
        packageName: TRUST_PACKAGE,
        boundaries,
        ...request
      });
    },
    verify(request: Partial<TrustVerifyWorkflowRequest> = {}) {
      return runTrustVerifyWorkflow({
        packageName: TRUST_PACKAGE,
        account: TRUST_ACCOUNT,
        boundaries,
        ...request
      });
    }
  };
}

// ---------------------------------------------------------------------------
// Read-only discovery: trust list
// ---------------------------------------------------------------------------

test('trust list is read-only and reports entries with exit 0', () => {
  const h = buildHarness({ seedEntries: [TRUST_ENTRY] });
  const result = h.list();
  assert.equal(result.state, 'LISTED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(result.entries?.length, 1);
  assert.equal(h.trust.applyCallCount(), 0);
  assert.equal(h.trust.revokeCallCount(), 0);
});

test('trust list flags multiple entries as a conflict finding and blocks mutation', () => {
  const h = buildHarness({
    seedEntries: [
      { ...TRUST_ENTRY, entryId: 'trust-fake-1' },
      { ...TRUST_ENTRY, entryId: 'trust-fake-2', repository: 'other-org/other-repo' }
    ]
  });
  const result = h.list();
  assert.equal(result.state, 'LISTED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(result.mutationBlocked, true);
  assert.ok(result.findings?.some((finding) => /multiple/i.test(finding)));
  assert.ok(JSON.stringify(result).includes('trust-fake-1') && JSON.stringify(result).includes('trust-fake-2'));
  // Read-only: no mutation was attempted against the multiple-entry conflict.
  assert.equal(h.trust.applyCallCount(), 0);
  assert.equal(h.trust.revokeCallCount(), 0);
});

test('trust list refuses to interpret a boundary failure and never mutates', () => {
  const h = buildHarness({ listError: new Error('fake native trust list failure') });
  const result = h.list();
  assert.equal(result.state, 'FAILED');
  assert.equal(result.exitCode, EXIT_CODES.operationalFailure);
  assert.equal(h.trust.applyCallCount(), 0);
});

test('trust list requires at least read permission', () => {
  const h = buildHarness({ writePermission: 'none' });
  const result = h.list();
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
});

// ---------------------------------------------------------------------------
// Read-only verification: shape check + conflict findings
// ---------------------------------------------------------------------------

test('trust verify is read-only, verifies result shape, exit 0', () => {
  const h = buildHarness({ seedEntries: [TRUST_ENTRY] });
  const result = h.verify();
  assert.equal(result.state, 'VERIFIED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(result.entries?.length, 1);
  assert.equal(h.trust.applyCallCount(), 0);
  assert.equal(h.trust.revokeCallCount(), 0);
});

test('trust verify with an invalid result shape blocks interpretation (exit 3) without mutation', () => {
  const h = buildHarness({ verifyShapeValid: false, seedEntries: [TRUST_ENTRY] });
  const result = h.verify();
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.ok(/shape/i.test(result.message));
  assert.equal(h.trust.applyCallCount(), 0);
});

test('trust verify reports multiple conflicting entries without mutation', () => {
  const h = buildHarness({
    verifyEntries: [
      { ...TRUST_ENTRY, entryId: 'trust-fake-1' },
      { ...TRUST_ENTRY, entryId: 'trust-fake-2' }
    ]
  });
  const result = h.verify();
  assert.equal(result.state, 'VERIFIED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(result.mutationBlocked, true);
  assert.ok(result.findings?.some((finding) => /conflict|multiple/i.test(finding)));
  assert.equal(h.trust.applyCallCount(), 0);
});

// ---------------------------------------------------------------------------
// Guarded apply: explicit stage-only permission, preflight, conflict stop
// ---------------------------------------------------------------------------

test('apply with explicit stage-only permission passes preflight and mutates exactly once', () => {
  const h = buildHarness();
  const result = h.apply();
  assert.equal(result.state, 'SUCCEEDED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(h.trust.applyCallCount(), 1);
  const call = h.trust.calls.apply[0];
  assert.ok(call);
  assert.ok(call.request.verified, 'every mutation records what was verified before it');
  assert.deepEqual(call.request.generatedArguments, ['trust', 'apply', TRUST_PACKAGE, TRUST_REPOSITORY, TRUST_WORKFLOW]);
});

test('apply NEVER generates --allow-publish or any flag in the native argument vector', () => {
  const h = buildHarness();
  const result = h.apply();
  assert.equal(result.state, 'SUCCEEDED');
  for (const call of h.trust.calls.apply) {
    for (const arg of call.request.generatedArguments) {
      assert.ok(!arg.startsWith('-'), `no flag may be generated, got ${arg}`);
      assert.ok(!/allow-publish|publish|token/i.test(arg), `forbidden argument: ${arg}`);
    }
  }
});

test('apply without explicit trustPermission is rejected (no publish permission implied)', () => {
  const h = buildHarness();
  for (const trustPermission of [undefined, '', 'publish', 'STAGE-ONLY']) {
    const result = h.apply({ trustPermission: trustPermission as 'stage-only' });
    assert.equal(result.state, 'USAGE_REJECTED');
    assert.equal(result.exitCode, EXIT_CODES.usageError);
    assert.equal(h.trust.applyCallCount(), 0);
  }
});

test('apply without the explicit stage-only confirmation is rejected', () => {
  const h = buildHarness();
  const result = h.apply({ confirmations: {} });
  assert.equal(result.state, 'USAGE_REJECTED');
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.equal(h.trust.applyCallCount(), 0);
});

test('CONFLICT STOP: multiple Trust entries display read-only findings and stop mutation (exit 3)', () => {
  const h = buildHarness({
    seedEntries: [
      { ...TRUST_ENTRY, entryId: 'trust-fake-1' },
      { ...TRUST_ENTRY, entryId: 'trust-fake-2' }
    ]
  });
  const result = h.apply();
  assert.equal(result.state, 'CONFLICT_STOP');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.ok(result.findings && result.findings.length >= 2, 'read-only findings are displayed');
  assert.equal(h.trust.applyCallCount(), 0);
  assert.equal(h.trust.revokeCallCount(), 0);
});

test('existing single Trust entry blocks apply (MUST NOT overwrite existing Trust)', () => {
  const h = buildHarness({ seedEntries: [TRUST_ENTRY] });
  const result = h.apply();
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.ok(/existing/i.test(result.message));
  assert.equal(h.trust.applyCallCount(), 0);
});

test('CONFLICT STOP: CLI/site capability mismatch stops automatic mutation (exit 3)', () => {
  const h = buildHarness({
    siteTrustCapability: { supported: false, detail: 'fake site does not report trusted publishers' }
  });
  const result = h.apply();
  assert.equal(result.state, 'CONFLICT_STOP');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.ok(/mismatch/i.test(result.message));
  assert.equal(h.trust.applyCallCount(), 0);
});

test('preflight: package absence blocks apply before mutation', () => {
  const h = buildHarness({ packageExists: false });
  const result = h.apply();
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(h.trust.applyCallCount(), 0);
});

test('preflight: 2FA disabled blocks apply before mutation', () => {
  const h = buildHarness({ twoFactorEnabled: false });
  const result = h.apply();
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(h.trust.applyCallCount(), 0);
});

test('preflight: missing write permission blocks apply before mutation', () => {
  for (const writePermission of ['none', 'read-only'] as const) {
    const h = buildHarness({ writePermission });
    const result = h.apply();
    assert.equal(result.state, 'BLOCKED_BY_POLICY');
    assert.equal(h.trust.applyCallCount(), 0);
  }
});

test('preflight: repository/workflow identity mismatch blocks apply before mutation', () => {
  const h = buildHarness();
  const result = h.apply({ repository: 'other-org/other-repo' });
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.ok(/identity/i.test(result.message));
  assert.equal(h.trust.applyCallCount(), 0);
});

test('preflight: missing npm version blocks apply before mutation', () => {
  const h = buildHarness({ npmVersion: '' });
  const result = h.apply();
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(h.trust.applyCallCount(), 0);
});

test('apply unavailable outcome stays unresolved (exit 4, no success claim)', () => {
  const h = buildHarness({ applyUnavailable: true });
  const result = h.apply();
  assert.equal(result.state, 'UNKNOWN_OUTCOME');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
});

test('apply confirmed failure maps to FAILED (exit 1)', () => {
  const h = buildHarness({ applyFailedMessage: 'fake confirmed failure' });
  const result = h.apply();
  assert.equal(result.state, 'FAILED');
  assert.equal(result.exitCode, EXIT_CODES.operationalFailure);
});

// ---------------------------------------------------------------------------
// Deadline rule: never invent, display, or persist a first-success deadline
// ---------------------------------------------------------------------------

test('apply by default shows and stores NO deadline', () => {
  const h = buildHarness();
  const result = h.apply();
  assert.equal(result.state, 'SUCCEEDED');
  assert.equal(result.deadline, undefined);
  assert.ok(!/"deadline"\s*:/.test(JSON.stringify(result)), 'no deadline key may appear in the default result');
});

test('unverified-deadline attempt is rejected and no deadline is displayed or stored', () => {
  const h = buildHarness();
  const result = h.apply({
    requestDeadlineDisplay: true,
    deadlineEvidence: [TRUST_UNPROVEN_DEADLINE_EVIDENCE]
  });
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(result.deadline, undefined);
  assert.ok(!/"deadline"\s*:/.test(JSON.stringify(result)), 'no deadline may be displayed or stored');
  assert.equal(h.trust.applyCallCount(), 0);
});

test('deadline request with NO evidence record at all is rejected', () => {
  const h = buildHarness();
  const result = h.apply({ requestDeadlineDisplay: true, deadlineEvidence: [] });
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.deadline, undefined);
  assert.equal(h.trust.applyCallCount(), 0);
});

test('verified deadline evidence displays the deadline with its versioned official source', () => {
  const h = buildHarness();
  const result = h.apply({
    requestDeadlineDisplay: true,
    deadlineEvidence: [TRUST_DEADLINE_EVIDENCE]
  });
  assert.equal(result.state, 'SUCCEEDED');
  assert.ok(result.deadline);
  assert.equal(result.deadline.evidenceSource, TRUST_DEADLINE_EVIDENCE.evidenceSource);
  assert.equal(result.deadline.text, TRUST_DEADLINE_EVIDENCE.verifiedDeadlineText);
});

test('deadline evidence whose npm version does not match the environment is rejected', () => {
  const h = buildHarness();
  const result = h.apply({
    requestDeadlineDisplay: true,
    deadlineEvidence: [{ ...TRUST_DEADLINE_EVIDENCE, npmVersion: '9.0.0' }]
  });
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.deadline, undefined);
});

// ---------------------------------------------------------------------------
// Guarded revoke: own destructive confirmation; never revokes existing Trust
// ---------------------------------------------------------------------------

test('revoke without its own destructive confirmation is rejected (exit 2)', () => {
  const h = buildHarness({ seedEntries: [TRUST_ENTRY] });
  const result = h.revoke({ confirmations: {} });
  assert.equal(result.state, 'USAGE_REJECTED');
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.equal(h.trust.revokeCallCount(), 0);
});

test('revoke MUST NOT revoke existing Trust: preflight entries block mutation (exit 3)', () => {
  const h = buildHarness({ seedEntries: [TRUST_ENTRY] });
  const result = h.revoke();
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.ok(/MUST NOT revoke existing Trust/i.test(result.message));
  assert.equal(h.trust.revokeCallCount(), 0);
});

test('revoke with NO entries has nothing to revoke and does not mutate (exit 3)', () => {
  const h = buildHarness();
  const result = h.revoke();
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.ok(/nothing to revoke/i.test(result.message));
  assert.equal(h.trust.revokeCallCount(), 0);
});

test('revoke preflight: capability mismatch is a conflict stop with findings', () => {
  const h = buildHarness({
    cliTrustCapability: { supported: false, detail: 'fake CLI lacks trusted-publisher support' }
  });
  const result = h.revoke();
  assert.equal(result.state, 'CONFLICT_STOP');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(h.trust.revokeCallCount(), 0);
});

// ---------------------------------------------------------------------------
// T-11 alignment: no second (double) throttle in the standalone trust workflows
// ---------------------------------------------------------------------------

test('trust workflows never sleep or space on their own (T-11 owns the >= 2s spacing)', () => {
  const h = buildHarness();
  h.list();
  h.verify();
  h.apply();
  h.revoke();
  assert.equal(h.clock.sleepCalls.length, 0, 'standalone trust workflows must not introduce a second throttle');
});

// ---------------------------------------------------------------------------
// Usage validation
// ---------------------------------------------------------------------------

test('apply with missing or empty required fields is a usage error before any boundary call', () => {
  const h = buildHarness();
  for (const partial of [
    { packageName: '' },
    { repository: '' },
    { workflow: '' },
    { account: '' }
  ]) {
    const result = h.apply(partial);
    assert.equal(result.state, 'USAGE_REJECTED');
    assert.equal(result.exitCode, EXIT_CODES.usageError);
  }
  assert.equal(h.trust.applyCallCount(), 0);
  assert.equal(h.trust.calls.list.length, 0);
});

test('verify with missing packageName is a usage error', () => {
  const h = buildHarness();
  const result = h.verify({ packageName: '' });
  assert.equal(result.state, 'USAGE_REJECTED');
  assert.equal(result.exitCode, EXIT_CODES.usageError);
});
