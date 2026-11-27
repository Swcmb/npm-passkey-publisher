// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderHelp } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { BULK_APPROVAL_STATUS, runStagePublishWorkflow, runStageApproveWorkflow, runStageInspectWorkflow, runStageListWorkflow } from '../../src/stage-workflow.js';
import { IllegalStageUseError } from '../../src/stage-boundaries.js';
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
  PLACEHOLDER_EVIDENCE,
  REGISTRY_URL,
  STAGE_EVIDENCE
} from '../fakes/stage-workflow-fixture.js';

function buildPublishHarness(stageConfig: Parameters<typeof createStrictStageBoundary>[0] = {}) {
  const fixture = freezeCandidate();
  const stage = createStrictStageBoundary({
    defaultReadDigest: fixture.candidate.digest,
    seedPublishedStageIds: ['stage-0001-fake'],
    ...stageConfig
  });
  const registry = createStrictRegistryBoundary({
    defaultMetadata: { version: PACKAGE_VERSION, distTags: { latest: PACKAGE_VERSION } },
    defaultTarballHex: fixture.candidate.digest.slice('sha256:'.length)
  });
  const clock = new FakeStageClock();
  return {
    stage,
    registry,
    publish(request: Record<string, unknown> = {}) {
      return runStagePublishWorkflow({
        runId: 'run-contract',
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
        firstStagePublish: false,
        publishPathEvidence: [STAGE_EVIDENCE],
        ...request
      } as Parameters<typeof runStagePublishWorkflow>[0]);
    }
  };
}

// FR-17: the frozen candidate .tgz package-spec is what `npm stage publish` receives.
test('contract: stage publish receives the frozen candidate artifact path byte-for-byte', () => {
  const fixture = freezeCandidate();
  const h = buildPublishHarness();
  const result = h.publish({});
  assert.equal(result.state, 'AWAITING_APPROVAL');
  assert.equal(h.stage.calls.publish.length, 1);
  assert.ok(h.stage.calls.publish[0]);
  assert.equal(h.stage.calls.publish[0].request.artifactPath, fixture.candidate.artifactPath);
});

// FR-17: directory-based implicit repacking is never acceptable — the boundary fake refuses.
test('contract: a directory package-spec is refused by the stage boundary (no repacking)', () => {
  const h = buildPublishHarness();
  assert.throws(() => {
    h.stage.publish({
      runId: 'run-contract',
      packageName: PACKAGE_NAME,
      packageVersion: PACKAGE_VERSION,
      artifactPath: '/fixture/pkg',
      registryUrl: REGISTRY_URL,
      account: ACCOUNT
    });
  }, IllegalStageUseError);
});

// Brief verify text: unknown placeholder behavior blocks before write.
test('contract: unknown placeholder consequence blocks the FIRST stage write (exit 4, zero writes)', () => {
  const h = buildPublishHarness();
  const result = h.publish({ firstStagePublish: true, placeholderEvidence: [] });
  assert.equal(result.state, 'NEEDS_USER_ACTION');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(h.stage.totalWriteCalls(), 0);
});

// Brief verify text: byte-identity behavior blocks before write when unproven.
test('contract: unproven no-repack behavior blocks before any write (exit 3)', () => {
  const h = buildPublishHarness();
  const result = h.publish({
    publishPathEvidence: [{ ...STAGE_EVIDENCE, noRepackProven: false }]
  });
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(h.stage.totalWriteCalls(), 0);
});

// Brief verify text: unavailable post-write read-back becomes UNKNOWN_OUTCOME.
test('contract: unavailable post-write staged-artifact read-back becomes UNKNOWN_OUTCOME', () => {
  const h = buildPublishHarness({ readArtifactUnavailable: ['stage-0001-fake'] });
  const result = h.publish({});
  assert.equal(result.state, 'UNKNOWN_OUTCOME');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
});

// Brief verify text: confirmed digest mismatch becomes POSTCONDITION_MISMATCH
// WITHOUT automatic retry, rollback, or republish.
test('contract: confirmed digest mismatch quarantines with exactly one publish and no approval or rejection', () => {
  const h = buildPublishHarness({
    readArtifactDigests: { 'stage-0001-fake': `sha256:${'9'.repeat(64)}` }
  });
  const result = h.publish({});
  assert.equal(result.state, 'POSTCONDITION_MISMATCH');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(h.stage.totalWriteCalls(), 1);
  assert.equal(h.stage.calls.approve.length, 0);
  assert.equal(h.stage.calls.reject.length, 0);
  assert.match(result.message, /no automatic retry, rollback, or republish/);
});

// FR-18: approval confirmation must include package, version, Stage ID,
// tarball hash, target account, and manifest hash.
test('contract: the approval summary carries all six required confirmation fields', () => {
  const fixture = freezeCandidate();
  const h = buildPublishHarness();
  const publishResult = h.publish({});
  assert.ok(publishResult.approvalRecord);
  const record = publishResult.approvalRecord;
  assert.deepEqual(Object.keys(record).sort(), [
    'manifestHash', 'packageName', 'packageVersion', 'stageId', 'tarballHash', 'targetAccount'
  ]);
  assert.equal(record.tarballHash, fixture.candidate.digest);
  assert.equal(record.stageId, publishResult.stageId);
  assert.equal(record.targetAccount, ACCOUNT);
  assert.equal(record.manifestHash, MANIFEST_HASH);
});

// FR-18: bulk approval stays experimental/unsupported.
test('contract: bulk approval is unsupported and per-Stage-ID approval is the only shape', () => {
  assert.equal(BULK_APPROVAL_STATUS, 'experimental-only-unsupported');
  const fixture = freezeCandidate();
  const stage = createStrictStageBoundary({
    defaultReadDigest: fixture.candidate.digest,
    seedPublishedStageIds: ['stage-0001-fake']
  });
  const registry = createStrictRegistryBoundary({
    defaultMetadata: { version: PACKAGE_VERSION, distTags: { latest: PACKAGE_VERSION } },
    defaultTarballHex: fixture.candidate.digest.slice('sha256:'.length)
  });
  const result = runStageApproveWorkflow({
    runId: 'run-contract',
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    registryUrl: REGISTRY_URL,
    account: ACCOUNT,
    targetNpmVersion: NPM_VERSION,
    manifestHash: MANIFEST_HASH,
    approvedDigest: fixture.candidate.digest,
    candidate: fixture.candidate,
    boundaries: { stage, registry, fs: fixture.fs, clock: new FakeStageClock() },
    stageId: ['a', 'b'] as unknown as string,
    confirmations: { approvalSummary: true }
  } as Parameters<typeof runStageApproveWorkflow>[0]);
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.match(result.message, /bulk approval/i);
});

// FR-17: the placeholder claim must never be presented as fact in help text
// or workflow messages without evidence.
test('contract: help text and workflow messages never assert the placeholder claim as fact', () => {
  assert.ok(!renderHelp().includes('0.0.0-stage'));
  const h = buildPublishHarness();
  const unverified = h.publish({ firstStagePublish: true, placeholderEvidence: [] });
  assert.ok(!unverified.message.includes('0.0.0-stage'));
  const confirmed = h.publish({
    firstStagePublish: true,
    placeholderEvidence: PLACEHOLDER_EVIDENCE,
    confirmations: { placeholderConsequence: true }
  });
  assert.ok(!confirmed.message.includes('0.0.0-stage'));
});

// FR-18: Stage-ID-specific list/inspect are real workflows driving the injected
// boundary, with result verification — not just boundary seams.
test('contract: stage list drives the injected boundary and verifies the returned records', () => {
  const fixture = freezeCandidate();
  const stage = createStrictStageBoundary({
    seedPublishedStageIds: ['stage-0001-fake'],
    defaultReadDigest: fixture.candidate.digest
  });
  const result = runStageListWorkflow({
    listRequest: {},
    boundaries: { stage, clock: new FakeStageClock() }
  });
  assert.equal(result.state, 'LISTED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(stage.calls.list.length, 1);
  assert.ok(result.records && result.records.some((record) => record.stageId === 'stage-0001-fake'));
});

test('contract: stage inspect drives the injected boundary and verifies the echoed Stage ID', () => {
  const fixture = freezeCandidate();
  const stage = createStrictStageBoundary({
    seedPublishedStageIds: ['stage-0001-fake'],
    defaultReadDigest: fixture.candidate.digest
  });
  const result = runStageInspectWorkflow({
    stageId: 'stage-0001-fake',
    boundaries: { stage, clock: new FakeStageClock() }
  });
  assert.equal(result.state, 'INSPECTED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(stage.calls.inspect.length, 1);
  assert.equal(stage.calls.inspect[0], 'stage-0001-fake');
  assert.ok(result.records && result.records[0] && result.records[0].stageId === 'stage-0001-fake');
});
