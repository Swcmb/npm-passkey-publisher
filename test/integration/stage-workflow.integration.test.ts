// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { EXIT_CODES } from '../../src/exit-codes.js';
import {
  runStageApproveWorkflow,
  runStagePublishWorkflow,
  type StageApproveWorkflowRequest,
  type StagePublishWorkflowRequest
} from '../../src/stage-workflow.js';
import {
  createStrictRegistryBoundary,
  createStrictStageBoundary,
  FakeStageClock,
  type StrictRegistryBoundary,
  type StrictStageBoundary
} from '../fakes/strict-stage-boundaries.js';
import {
  ACCOUNT,
  freezeCandidate,
  MANIFEST_HASH,
  NPM_VERSION,
  PACKAGE_NAME,
  PACKAGE_VERSION,
  PLACEHOLDER_EVIDENCE,
  REGISTRY_URL,
  STAGE_EVIDENCE
} from '../fakes/stage-workflow-fixture.js';

interface LifecycleHarness {
  stage: StrictStageBoundary;
  registry: StrictRegistryBoundary;
  stageConfig: Parameters<typeof createStrictStageBoundary>[0];
  registryConfig: Parameters<typeof createStrictRegistryBoundary>[0];
  publish(request?: Partial<StagePublishWorkflowRequest>): ReturnType<typeof runStagePublishWorkflow>;
  approve(request?: Partial<StageApproveWorkflowRequest>): ReturnType<typeof runStageApproveWorkflow>;
}

function buildLifecycle(
  stageConfig: Parameters<typeof createStrictStageBoundary>[0] = {},
  registryConfig: Parameters<typeof createStrictRegistryBoundary>[0] = {}
): LifecycleHarness {
  const fixture = freezeCandidate();
  const effectiveStageConfig = { defaultReadDigest: fixture.candidate.digest, ...stageConfig };
  const effectiveRegistryConfig = {
    defaultMetadata: { version: PACKAGE_VERSION, distTags: { latest: PACKAGE_VERSION } },
    defaultTarballHex: fixture.candidate.digest.slice('sha256:'.length),
    ...registryConfig
  };
  const stage = createStrictStageBoundary(effectiveStageConfig);
  const registry = createStrictRegistryBoundary(effectiveRegistryConfig);
  const clock = new FakeStageClock();
  const base = {
    runId: 'run-lifecycle',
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
    stageConfig: effectiveStageConfig,
    registryConfig: effectiveRegistryConfig,
    publish(request: Partial<StagePublishWorkflowRequest> = {}) {
      return runStagePublishWorkflow({
        ...base,
        path: 'stage-first',
        firstStagePublish: true,
        publishPathEvidence: [STAGE_EVIDENCE],
        placeholderEvidence: PLACEHOLDER_EVIDENCE,
        confirmations: { placeholderConsequence: true },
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

test('integration: full Stage-first lifecycle from first publish through approval to verified registry postconditions', () => {
  const h = buildLifecycle();

  const publishResult = h.publish();
  assert.equal(publishResult.state, 'AWAITING_APPROVAL');
  assert.equal(publishResult.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(publishResult.stageId, 'stage-0001-fake');
  assert.ok(publishResult.approvalRecord);

  const approveResult = h.approve({ stageId: publishResult.stageId });
  assert.equal(approveResult.state, 'SUCCEEDED');
  assert.equal(approveResult.exitCode, EXIT_CODES.success);

  // Call order across the whole lifecycle: publish -> stage read-back (twice:
  // once after publish, once as the approval read-back gate) -> approve ->
  // registry metadata -> registry tarball.
  assert.equal(h.stage.calls.publish.length, 1);
  assert.equal(h.stage.calls.readArtifact.filter((id) => id === publishResult.stageId).length, 2);
  assert.equal(h.stage.calls.approve.length, 1);
  assert.equal(h.registry.calls.metadata.length, 1);
  assert.equal(h.registry.calls.tarball.length, 1);
});

test('integration: UNKNOWN_OUTCOME after publish stops the run and only an explicit retry publishes again', () => {
  // First invocation models an unavailable outcome after a possible write.
  const h = buildLifecycle({ publishUnavailable: true });
  const first = h.publish();
  assert.equal(first.state, 'UNKNOWN_OUTCOME');
  assert.equal(first.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(h.stage.calls.publish.length, 1);

  // The workflow itself never retries; a fresh explicit invocation (user-directed)
  // runs the gates again and publishes.
  const h2 = buildLifecycle();
  const second = h2.publish();
  assert.equal(second.state, 'AWAITING_APPROVAL');
  assert.equal(h2.stage.calls.publish.length, 1);
});

test('integration: postcondition mismatch quarantines the lifecycle without any further write', () => {
  const h = buildLifecycle({}, { defaultTarballHex: 'f'.repeat(64) });
  const publishResult = h.publish();
  assert.equal(publishResult.state, 'AWAITING_APPROVAL');

  const approveResult = h.approve({ stageId: publishResult.stageId });
  assert.equal(approveResult.state, 'POSTCONDITION_MISMATCH');
  assert.equal(approveResult.exitCode, EXIT_CODES.policyBlock);
  assert.match(approveResult.message, /no automatic retry/);

  // The workflow performed no rollback, republish, or dependent write.
  assert.equal(h.stage.calls.publish.length, 1);
  assert.equal(h.stage.calls.publishDirect.length, 0);
  assert.equal(h.stage.calls.reject.length, 0);
});
