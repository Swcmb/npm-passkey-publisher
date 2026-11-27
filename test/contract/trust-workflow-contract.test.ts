// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { NPM_COMMAND_CATALOG } from '../../src/npm-exec.js';
import { createStrictTrustBoundary } from '../fakes/strict-trust-boundaries.js';
import {
  TRUST_ACCOUNT,
  TRUST_PACKAGE,
  TRUST_REPOSITORY,
  TRUST_WORKFLOW
} from '../fakes/trust-workflow-fixture.js';
import { runTrustApplyWorkflow } from '../../src/trust-workflow.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { FakeTrustClock } from '../fakes/strict-trust-boundaries.js';

/**
 * T-14 contract coverage: FR-19 catalog alignment, AC-14 generated-argument
 * inspection, conflict fixtures, and the deadline evidence gate contract.
 */

test('trust command catalog entries keep FR-19 shapes and risk classes', () => {
  const trustEntries = NPM_COMMAND_CATALOG.filter((entry) => entry.family === 'trust');
  const byId = new Map(trustEntries.map((entry) => [entry.id, entry]));
  assert.ok(byId.get('npm-trust-apply'));
  assert.equal(byId.get('npm-trust-apply')?.riskClass, 'state-changing');
  assert.equal(byId.get('npm-trust-apply')?.auth, 'native-oidc');
  assert.equal(byId.get('npm-trust-revoke')?.riskClass, 'destructive');
  assert.equal(byId.get('npm-trust-list')?.riskClass, 'read-only');
  assert.equal(byId.get('npm-trust-verify')?.riskClass, 'read-only');
  for (const entry of trustEntries) {
    assert.match(entry.upstreamSourceRef, /https:\/\/docs\.npmjs\.com\//);
  }
});

test('AC-14: generated trust apply arguments are inspectable and never contain --allow-publish', () => {
  const trust = createStrictTrustBoundary();
  const result = runTrustApplyWorkflow({
    packageName: TRUST_PACKAGE,
    repository: TRUST_REPOSITORY,
    workflow: TRUST_WORKFLOW,
    account: TRUST_ACCOUNT,
    trustPermission: 'stage-only',
    confirmations: { stageOnlyTrust: true },
    boundaries: { trust, clock: new FakeTrustClock() }
  });
  assert.equal(result.state, 'SUCCEEDED');
  assert.ok(result.generatedArguments, 'the workflow exposes the generated argument vector for inspection');
  const serialized = JSON.stringify(result.generatedArguments);
  assert.ok(!serialized.includes('allow-publish'), 'no --allow-publish may ever be generated');
  assert.ok(!serialized.includes('--'), 'no flag of any kind may be generated for trust apply');
  // The boundary also received exactly the inspected vector.
  assert.deepEqual(trust.calls.apply[0]?.request.generatedArguments, result.generatedArguments);
});

test('conflict fixture: multiple Trust entries stop automatic mutation with read-only findings', () => {
  const trust = createStrictTrustBoundary({
    seedEntries: [
      { packageName: TRUST_PACKAGE, repository: TRUST_REPOSITORY, workflow: TRUST_WORKFLOW, entryId: 'trust-fake-1' },
      { packageName: TRUST_PACKAGE, repository: 'other-org/other-repo', workflow: TRUST_WORKFLOW, entryId: 'trust-fake-2' }
    ]
  });
  const result = runTrustApplyWorkflow({
    packageName: TRUST_PACKAGE,
    repository: TRUST_REPOSITORY,
    workflow: TRUST_WORKFLOW,
    account: TRUST_ACCOUNT,
    trustPermission: 'stage-only',
    confirmations: { stageOnlyTrust: true },
    boundaries: { trust, clock: new FakeTrustClock() }
  });
  assert.equal(result.state, 'CONFLICT_STOP');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.ok(result.findings?.length);
  assert.equal(trust.calls.apply.length, 0);
});

test('unverified capability fixture blocks mutation before any write', () => {
  const trust = createStrictTrustBoundary({ twoFactorEnabled: false });
  const result = runTrustApplyWorkflow({
    packageName: TRUST_PACKAGE,
    repository: TRUST_REPOSITORY,
    workflow: TRUST_WORKFLOW,
    account: TRUST_ACCOUNT,
    trustPermission: 'stage-only',
    confirmations: { stageOnlyTrust: true },
    boundaries: { trust, clock: new FakeTrustClock() }
  });
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(trust.calls.apply.length, 0);
});

test('every successful mutation records its verified preflight record', () => {
  const trust = createStrictTrustBoundary();
  const result = runTrustApplyWorkflow({
    packageName: TRUST_PACKAGE,
    repository: TRUST_REPOSITORY,
    workflow: TRUST_WORKFLOW,
    account: TRUST_ACCOUNT,
    trustPermission: 'stage-only',
    confirmations: { stageOnlyTrust: true },
    boundaries: { trust, clock: new FakeTrustClock() }
  });
  assert.equal(result.state, 'SUCCEEDED');
  const verified = result.verified;
  assert.ok(verified);
  assert.equal(verified.packageExists, true);
  assert.equal(verified.twoFactorEnabled, true);
  assert.equal(verified.writePermission, 'read-write');
  assert.equal(verified.existingEntryCount, 0);
  assert.equal(verified.cliTrustSupported, true);
  assert.equal(verified.siteTrustSupported, true);
});
