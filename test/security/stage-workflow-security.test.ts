// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { EXIT_CODES } from '../../src/exit-codes.js';
import {
  runStageApproveWorkflow,
  runStagePublishWorkflow,
  runStageRejectWorkflow,
  type StageApproveWorkflowRequest,
  type StagePublishWorkflowRequest
} from '../../src/stage-workflow.js';
import {
  createStrictRegistryBoundary,
  createStrictStageBoundary,
  FakeStageClock
} from '../fakes/strict-stage-boundaries.js';
import { SecretBoundaryError } from '../fakes/strict-keepass-cli.js';
import {
  ACCOUNT,
  freezeCandidate,
  MANIFEST_HASH,
  NPM_VERSION,
  PACKAGE_NAME,
  PACKAGE_VERSION,
  REGISTRY_URL,
  STAGE_EVIDENCE
} from '../fakes/stage-workflow-fixture.js';

const SENTINEL = 'sk-security-secret0123456789';

function buildHarness(stageConfig: Parameters<typeof createStrictStageBoundary>[0] = {}) {
  const fixture = freezeCandidate();
  const stage = createStrictStageBoundary({ defaultReadDigest: fixture.candidate.digest, ...stageConfig });
  const registry = createStrictRegistryBoundary({
    defaultMetadata: { version: PACKAGE_VERSION, distTags: { latest: PACKAGE_VERSION } },
    defaultTarballHex: fixture.candidate.digest.slice('sha256:'.length)
  });
  const clock = new FakeStageClock();
  const base = {
    runId: 'run-security',
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    registryUrl: REGISTRY_URL,
    account: ACCOUNT,
    targetNpmVersion: NPM_VERSION,
    manifestHash: MANIFEST_HASH,
    approvedDigest: fixture.candidate.digest,
    candidate: fixture.candidate,
    boundaries: { stage, registry, fs: fixture.fs, clock }
  };
  return {
    stage,
    registry,
    publish(request: Partial<StagePublishWorkflowRequest> = {}) {
      return runStagePublishWorkflow({
        ...base,
        path: 'stage-first',
        firstStagePublish: false,
        publishPathEvidence: [STAGE_EVIDENCE],
        ...request
      });
    },
    approve(request: Partial<StageApproveWorkflowRequest> = {}) {
      return runStageApproveWorkflow({
        ...base,
        stageId: 'stage-0001-fake',
        confirmations: { approvalSummary: true },
        ...request
      });
    }
  };
}

test('security: sentinel-bearing packageName never reaches the stage boundary (exit 3, zero calls)', () => {
  const h = buildHarness();
  const result = h.publish({ packageName: `pkg-${SENTINEL}` });
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(h.stage.calls.publish.length, 0);
  assert.equal(h.stage.calls.publishDirect.length, 0);
});

for (const field of ['runId', 'account', 'registryUrl', 'manifestHash', 'approvedDigest', 'packageVersion', 'targetNpmVersion'] as const) {
  test(`security: sentinel in field=${field} blocks before any boundary call`, () => {
    const h = buildHarness();
    const result = h.publish({ [field]: SENTINEL });
    assert.equal(result.state, 'BLOCKED_BY_POLICY');
    assert.equal(result.exitCode, EXIT_CODES.policyBlock);
    assert.equal(h.stage.calls.publish.length, 0);
    assert.equal(h.stage.calls.publishDirect.length, 0);
  });
}

test('security: sentinel-bearing Stage ID never reaches the approve boundary', () => {
  const h = buildHarness();
  const result = h.approve({ stageId: `stage-${SENTINEL}` });
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(h.stage.calls.approve.length, 0);
});

test('security: sentinel-bearing Stage ID never reaches the reject boundary', () => {
  const stage = createStrictStageBoundary();
  const result = runStageRejectWorkflow({
    stageId: `stage-${SENTINEL}`,
    confirmations: { rejectDestructive: true },
    boundaries: { stage, clock: new FakeStageClock() }
  });
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(stage.calls.reject.length, 0);
});

test('security: the stage boundary fake itself rejects sentinel arguments (defense in depth)', () => {
  const stage = createStrictStageBoundary();
  assert.throws(() => {
    stage.publish({
      runId: 'run-x',
      packageName: `pkg-${SENTINEL}`,
      packageVersion: PACKAGE_VERSION,
      artifactPath: '/fixture/artifacts/pkg-1.2.3.tgz',
      registryUrl: REGISTRY_URL,
      account: ACCOUNT
    });
  }, SecretBoundaryError);
  assert.throws(() => {
    stage.approve('stage-x', {
      packageName: PACKAGE_NAME,
      packageVersion: PACKAGE_VERSION,
      stageId: 'stage-x',
      tarballHash: `sha256:${SENTINEL}`,
      targetAccount: ACCOUNT,
      manifestHash: MANIFEST_HASH
    });
  }, SecretBoundaryError);
});

test('security: the registry boundary fake itself rejects sentinel arguments', () => {
  const registry = createStrictRegistryBoundary({ defaultTarballHex: 'b'.repeat(64) });
  assert.throws(() => registry.versionMetadata(`pkg-${SENTINEL}`), SecretBoundaryError);
  assert.throws(() => registry.tarballSha256(`pkg-${SENTINEL}`, PACKAGE_VERSION), SecretBoundaryError);
});

test('security: happy-path observable surface (message, audit, approval record) is sentinel-free', () => {
  const h = buildHarness();
  const publishResult = h.publish({});
  const surfaces = [
    publishResult.message,
    JSON.stringify(publishResult.audit),
    JSON.stringify(publishResult.approvalRecord ?? {})
  ];
  for (const surface of surfaces) {
    assert.ok(!surface.includes(SENTINEL));
  }
  const approveResult = h.approve({ stageId: publishResult.stageId });
  assert.ok(!approveResult.message.includes(SENTINEL));
  assert.ok(!JSON.stringify(approveResult.audit).includes(SENTINEL));
});
