// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { runStagePublishWorkflow, type StagePublishWorkflowRequest } from '../../src/stage-workflow.js';
import {
  createStrictRegistryBoundary,
  createStrictStageBoundary,
  FakeStageClock
} from '../fakes/strict-stage-boundaries.js';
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

/**
 * T-13 phase gates (PLAN.md verify text):
 * - unknown placeholder or byte-identity behavior blocks before write;
 * - unavailable post-write read-back becomes UNKNOWN_OUTCOME;
 * - confirmed digest mismatch becomes POSTCONDITION_MISMATCH without
 *   automatic retry/rollback/republish.
 */

interface GateHarness {
  stage: ReturnType<typeof createStrictStageBoundary>;
  publish(request?: Partial<StagePublishWorkflowRequest>): ReturnType<typeof runStagePublishWorkflow>;
}

function buildGateHarness(stageConfig: Parameters<typeof createStrictStageBoundary>[0] = {}): GateHarness {
  const fixture = freezeCandidate();
  const stage = createStrictStageBoundary({ defaultReadDigest: fixture.candidate.digest, ...stageConfig });
  const registry = createStrictRegistryBoundary({
    defaultMetadata: { version: PACKAGE_VERSION, distTags: { latest: PACKAGE_VERSION } },
    defaultTarballHex: 'b'.repeat(64)
  });
  const clock = new FakeStageClock();
  return {
    stage,
    publish(request: Partial<StagePublishWorkflowRequest> = {}) {
      return runStagePublishWorkflow({
        runId: 'run-phase-gate',
        packageName: PACKAGE_NAME,
        packageVersion: PACKAGE_VERSION,
        registryUrl: REGISTRY_URL,
        account: ACCOUNT,
        targetNpmVersion: NPM_VERSION,
        manifestHash: MANIFEST_HASH,
        approvedDigest: fixture.candidate.digest,
        candidate: fixture.candidate,
        boundaries: { stage, registry, fs: fixture.fs, clock },
        path: 'stage-first',
        firstStagePublish: true,
        publishPathEvidence: [STAGE_EVIDENCE],
        ...request
      });
    }
  };
}

test('phase-gate: unknown placeholder behavior blocks the first stage write before any write', () => {
  const h = buildGateHarness();
  const result = h.publish({ placeholderEvidence: [] });
  assert.equal(result.state, 'NEEDS_USER_ACTION');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(h.stage.totalWriteCalls(), 0);
});

test('phase-gate: unproven byte-identity (no-repack) behavior blocks before any write', () => {
  const h = buildGateHarness();
  const result = h.publish({
    publishPathEvidence: [{ ...STAGE_EVIDENCE, noRepackProven: false }],
    placeholderEvidence: []
  });
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(h.stage.totalWriteCalls(), 0);
});

test('phase-gate: unavailable post-write read-back becomes UNKNOWN_OUTCOME', () => {
  const h = buildGateHarness({ readArtifactUnavailable: ['stage-0001-fake'] });
  const result = h.publish({ firstStagePublish: false });
  assert.equal(result.state, 'UNKNOWN_OUTCOME');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
});

test('phase-gate: confirmed digest mismatch becomes POSTCONDITION_MISMATCH without automatic retry, rollback, or republish', () => {
  const h = buildGateHarness({
    readArtifactDigests: { 'stage-0001-fake': `sha256:${'7'.repeat(64)}` }
  });
  const result = h.publish({ firstStagePublish: false });
  assert.equal(result.state, 'POSTCONDITION_MISMATCH');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(h.stage.calls.publish.length, 1);
  assert.equal(h.stage.calls.publishDirect.length, 0);
  assert.equal(h.stage.calls.approve.length, 0);
  assert.equal(h.stage.calls.reject.length, 0);
  assert.match(result.message, /no automatic retry, rollback, or republish/);
});
