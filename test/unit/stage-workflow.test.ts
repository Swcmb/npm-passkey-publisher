// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  runStageApproveWorkflow,
  runStageDownloadWorkflow,
  runStageInspectWorkflow,
  runStageListWorkflow,
  runStagePublishWorkflow,
  runStageRejectWorkflow,
  type StageApproveWorkflowRequest,
  type StageDownloadWorkflowRequest,
  type StageInspectWorkflowRequest,
  type StageListWorkflowRequest,
  type StagePublishWorkflowRequest,
  type StageRejectWorkflowRequest
} from '../../src/stage-workflow.js';
import { evaluatePlaceholderEvidence } from '../../src/placeholder-evidence.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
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
  STAGE_EVIDENCE,
  STAGE_ONLY_EVIDENCE
} from '../fakes/stage-workflow-fixture.js';

interface Harness {
  fixture: ReturnType<typeof freezeCandidate>;
  stage: StrictStageBoundary;
  registry: StrictRegistryBoundary;
  publish(request: Partial<StagePublishWorkflowRequest>): ReturnType<typeof runStagePublishWorkflow>;
  approve(request: Partial<StageApproveWorkflowRequest>): ReturnType<typeof runStageApproveWorkflow>;
  reject(request: Partial<StageRejectWorkflowRequest>): ReturnType<typeof runStageRejectWorkflow>;
  list(request: Partial<StageListWorkflowRequest>): ReturnType<typeof runStageListWorkflow>;
  inspect(request: Partial<StageInspectWorkflowRequest>): ReturnType<typeof runStageInspectWorkflow>;
  download(request: Partial<StageDownloadWorkflowRequest>): ReturnType<typeof runStageDownloadWorkflow>;
}

function buildHarness(options: {
  stageConfig?: Parameters<typeof createStrictStageBoundary>[0];
  registryConfig?: Parameters<typeof createStrictRegistryBoundary>[0];
  tamperArtifact?: boolean;
  uncleanCandidate?: boolean;
} = {}): Harness {
  const fixture = freezeCandidate();
  if (options.tamperArtifact) fixture.fs.seedFile(fixture.candidate.artifactPath, 'TAMPERED');
  let candidate = fixture.candidate;
  if (options.uncleanCandidate) {
    // Recreate a candidate whose contents include an exclusion finding.
    candidate = {
      ...fixture.candidate,
      contents: ['.env', 'package.json'],
      contentExclusions: [{ code: 'excluded-file:env-file', severity: 'blocker', detail: '.env' }],
      clean: false
    };
  }
  const stage = createStrictStageBoundary({
    defaultReadDigest: fixture.candidate.digest,
    seedPublishedStageIds: ['stage-0001-fake'],
    ...(options.stageConfig ?? {})
  });
  const registry = createStrictRegistryBoundary({
    defaultMetadata: {
      version: PACKAGE_VERSION,
      distTags: { latest: PACKAGE_VERSION }
    },
    defaultTarballHex: fixture.candidate.digest.slice('sha256:'.length),
    ...(options.registryConfig ?? {})
  });
  const clock = new FakeStageClock();
  const base = {
    runId: 'run-stage-1',
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    registryUrl: REGISTRY_URL,
    account: ACCOUNT,
    targetNpmVersion: NPM_VERSION,
    manifestHash: MANIFEST_HASH,
    approvedDigest: fixture.candidate.digest,
    candidate,
    boundaries: { stage, registry, fs: fixture.fs, clock }
  };
  return {
    fixture,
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
    },
    reject(request: Partial<StageRejectWorkflowRequest> = {}) {
      return runStageRejectWorkflow({
        stageId: 'stage-0001-fake',
        confirmations: { rejectDestructive: true },
        boundaries: { stage, clock },
        ...request
      });
    },
    list(request: Partial<StageListWorkflowRequest> = {}) {
      return runStageListWorkflow({
        listRequest: {},
        boundaries: { stage, clock },
        ...request
      });
    },
    inspect(request: Partial<StageInspectWorkflowRequest> = {}) {
      return runStageInspectWorkflow({
        stageId: 'stage-0001-fake',
        boundaries: { stage, clock },
        ...request
      });
    },
    download(request: Partial<StageDownloadWorkflowRequest> = {}) {
      return runStageDownloadWorkflow({
        stageId: 'stage-0001-fake',
        boundaries: { stage, clock },
        ...request
      });
    }
  };
}

// ---------------------------------------------------------------------------
// Placeholder gate (FR-17)
// ---------------------------------------------------------------------------

test('stage-first: first publish without placeholder evidence blocks before any write with NEEDS_USER_ACTION', () => {
  const h = buildHarness();
  const result = h.publish({ firstStagePublish: true, placeholderEvidence: [] });
  assert.equal(result.state, 'NEEDS_USER_ACTION');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(h.stage.totalWriteCalls(), 0);
  assert.match(result.message, /UNVERIFIED/);
  assert.ok(!result.message.includes('0.0.0-stage'));
});

test('stage-first: verified placeholder evidence without explicit confirmation stops before any write and presents only the evidence-recorded consequence', () => {
  const h = buildHarness();
  const result = h.publish({
    firstStagePublish: true,
    placeholderEvidence: PLACEHOLDER_EVIDENCE,
    confirmations: {}
  });
  assert.equal(result.state, 'NEEDS_USER_ACTION');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(h.stage.totalWriteCalls(), 0);
  assert.match(result.message, /CONFIRMATION REQUIRED/);
  // The presented consequence comes verbatim from the evidence record.
  assert.ok(PLACEHOLDER_EVIDENCE[0] && result.message.includes(PLACEHOLDER_EVIDENCE[0].consequence));});

test('stage-first: first publish with verified evidence and explicit confirmation proceeds', () => {
  const h = buildHarness();
  const result = h.publish({
    firstStagePublish: true,
    placeholderEvidence: PLACEHOLDER_EVIDENCE,
    confirmations: { placeholderConsequence: true }
  });
  assert.equal(result.state, 'AWAITING_APPROVAL');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(h.stage.calls.publish.length, 1);
});

test('stage-first: non-first publish skips the placeholder gate', () => {
  const h = buildHarness();
  const result = h.publish({ firstStagePublish: false, placeholderEvidence: undefined });
  assert.equal(result.state, 'AWAITING_APPROVAL');
  assert.equal(h.stage.calls.publish.length, 1);
});

// ---------------------------------------------------------------------------
// Frozen-candidate + publish-path gates
// ---------------------------------------------------------------------------

test('stage publish path blocked before any write when no publish-path evidence exists', () => {
  const h = buildHarness();
  const result = h.publish({ publishPathEvidence: [] });
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(h.stage.totalWriteCalls(), 0);
});

test('stage publish path blocked when evidence does not prove no-repack consumption', () => {
  const h = buildHarness();
  const result = h.publish({ publishPathEvidence: [{ ...STAGE_EVIDENCE, noRepackProven: false }] });
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(h.stage.totalWriteCalls(), 0);
});

test('tampered frozen candidate blocks before any write', () => {
  const h = buildHarness({ tamperArtifact: true });
  const result = h.publish({});
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(h.stage.totalWriteCalls(), 0);
});

test('approved digest not bound to the frozen candidate blocks before any write', () => {
  const h = buildHarness();
  const result = h.publish({ approvedDigest: `sha256:${'c'.repeat(64)}` });
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(h.stage.totalWriteCalls(), 0);
});

test('unclean frozen candidate blocks before any write', () => {
  const h = buildHarness({ uncleanCandidate: true });
  const result = h.publish({});
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(h.stage.totalWriteCalls(), 0);
});

// ---------------------------------------------------------------------------
// Stage publish execution and stage-artifact read-back gate
// ---------------------------------------------------------------------------

test('stage publish records the Stage ID and passes the frozen .tgz package-spec unchanged', () => {
  const h = buildHarness();
  const result = h.publish({});
  assert.equal(result.state, 'AWAITING_APPROVAL');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(result.stageId, 'stage-0001-fake');
  assert.ok(h.stage.calls.publish[0]);
  assert.equal(h.stage.calls.publish[0].request.artifactPath, h.fixture.candidate.artifactPath);
  const record = result.approvalRecord;
  assert.ok(record);
  assert.equal(record.packageName, PACKAGE_NAME);
  assert.equal(record.packageVersion, PACKAGE_VERSION);
  assert.equal(record.stageId, 'stage-0001-fake');
  assert.equal(record.tarballHash, h.fixture.candidate.digest);
  assert.equal(record.targetAccount, ACCOUNT);
  assert.equal(record.manifestHash, MANIFEST_HASH);
});

test('stage publish outcome unavailable becomes UNKNOWN_OUTCOME, not success or failure', () => {
  const h = buildHarness({ stageConfig: { publishUnavailable: true } });
  const result = h.publish({});
  assert.equal(result.state, 'UNKNOWN_OUTCOME');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.match(result.message, /reconcile before any retry/);
});

test('stage publish confirmed failure becomes FAILED', () => {
  const h = buildHarness({ stageConfig: { publishFailedMessage: 'npm refused' } });
  const result = h.publish({});
  assert.equal(result.state, 'FAILED');
  assert.equal(result.exitCode, EXIT_CODES.operationalFailure);
});

test('unavailable staged-artifact read-back after publish becomes UNKNOWN_OUTCOME and keeps the Stage ID', () => {
  const h = buildHarness({ stageConfig: { readArtifactUnavailable: ['stage-0001-fake'] } });
  const result = h.publish({});
  assert.equal(result.state, 'UNKNOWN_OUTCOME');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(result.stageId, 'stage-0001-fake');
});

test('confirmed staged-artifact digest mismatch blocks approval with POSTCONDITION_MISMATCH and no approval call', () => {
  const h = buildHarness({
    stageConfig: { readArtifactDigests: { 'stage-0001-fake': `sha256:${'d'.repeat(64)}` } }
  });
  const result = h.publish({});
  assert.equal(result.state, 'POSTCONDITION_MISMATCH');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.match(result.message, /no automatic retry/);
  assert.equal(h.stage.calls.approve.length, 0);
  assert.equal(h.stage.calls.reject.length, 0);
});

// ---------------------------------------------------------------------------
// Direct-first path
// ---------------------------------------------------------------------------

test('direct-first without a separate explicit risk confirmation stops before any write', () => {
  const h = buildHarness();
  const result = h.publish({
    path: 'direct-first',
    confirmations: {}
  });
  assert.equal(result.state, 'NEEDS_USER_ACTION');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(h.stage.totalWriteCalls(), 0);
});

test('direct-first requires evidence proving BOTH no-repack and registry read-back', () => {
  const h = buildHarness();
  const result = h.publish({
    path: 'direct-first',
    publishPathEvidence: [STAGE_ONLY_EVIDENCE],
    confirmations: { directRisk: true }
  });
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(h.stage.totalWriteCalls(), 0);
});

test('direct-first happy path passes the frozen .tgz to the native publish boundary and verifies registry postconditions', () => {
  const h = buildHarness();
  const result = h.publish({
    path: 'direct-first',
    confirmations: { directRisk: true }
  });
  assert.equal(result.state, 'SUCCEEDED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(h.stage.calls.publishDirect.length, 1);
  assert.ok(h.stage.calls.publishDirect[0]);
  assert.equal(h.stage.calls.publishDirect[0].artifactPath, h.fixture.candidate.artifactPath);
  assert.equal(h.registry.calls.tarball.length, 1);
});

test('direct publish result that cannot be verified becomes UNKNOWN_OUTCOME', () => {
  const h = buildHarness({
    stageConfig: {
      publishDirectRespond: () => ({ packageName: 'wrong', packageVersion: PACKAGE_VERSION })
    }
  });
  const result = h.publish({
    path: 'direct-first',
    confirmations: { directRisk: true }
  });
  assert.equal(result.state, 'UNKNOWN_OUTCOME');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
});

// ---------------------------------------------------------------------------
// Approve (FR-18)
// ---------------------------------------------------------------------------

test('approve verifies the staged artifact read-back, records the full confirmation, and succeeds after registry postconditions', () => {
  const h = buildHarness();
  const result = h.approve({});
  assert.equal(result.state, 'SUCCEEDED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(h.stage.calls.approve.length, 1);
  assert.ok(h.stage.calls.approve[0]);
  const record = h.stage.calls.approve[0].record;
  assert.equal(record.packageName, PACKAGE_NAME);
  assert.equal(record.packageVersion, PACKAGE_VERSION);
  assert.equal(record.stageId, 'stage-0001-fake');
  assert.equal(record.tarballHash, h.fixture.candidate.digest);
  assert.equal(record.targetAccount, ACCOUNT);
  assert.equal(record.manifestHash, MANIFEST_HASH);
  assert.equal(h.registry.calls.tarball.length, 1);
});

test('approve without the explicit approval-summary confirmation presents the record and stops before the write', () => {
  const h = buildHarness();
  const result = h.approve({ confirmations: {} });
  assert.equal(result.state, 'NEEDS_USER_ACTION');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.ok(result.approvalRecord);
  assert.equal(h.stage.calls.approve.length, 0);
});

test('approve blocked when the staged artifact read-back digest mismatches', () => {
  const h = buildHarness({
    stageConfig: { readArtifactDigests: { 'stage-0001-fake': `sha256:${'e'.repeat(64)}` } }
  });
  const result = h.approve({});
  assert.equal(result.state, 'POSTCONDITION_MISMATCH');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(h.stage.calls.approve.length, 0);
});

test('approve blocked with UNKNOWN_OUTCOME when the staged artifact read-back is unavailable', () => {
  const h = buildHarness({ stageConfig: { readArtifactUnavailable: ['stage-0001-fake'] } });
  const result = h.approve({});
  assert.equal(result.state, 'UNKNOWN_OUTCOME');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(h.stage.calls.approve.length, 0);
});

test('approve stops with UNKNOWN_OUTCOME when the registry tarball read-back is unavailable', () => {
  const h = buildHarness({ registryConfig: { unavailableFor: [PACKAGE_NAME] } });
  const result = h.approve({});
  assert.equal(result.state, 'UNKNOWN_OUTCOME');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
});

test('approve reports POSTCONDITION_MISMATCH on a confirmed registry digest mismatch without retry', () => {
  const h = buildHarness({ registryConfig: { defaultTarballHex: 'f'.repeat(64) } });
  const result = h.approve({});
  assert.equal(result.state, 'POSTCONDITION_MISMATCH');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(h.stage.calls.approve.length, 1); // approval itself verified before registry read-back
});

test('approve reports POSTCONDITION_MISMATCH when the final registry version differs', () => {
  const h = buildHarness({
    registryConfig: { defaultMetadata: { version: '9.9.9', distTags: { latest: '9.9.9' } } }
  });
  const result = h.approve({});
  assert.equal(result.state, 'POSTCONDITION_MISMATCH');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
});

test('approve reports POSTCONDITION_MISMATCH when the dist-tag does not point at the approved version', () => {
  const h = buildHarness({
    registryConfig: { defaultMetadata: { version: PACKAGE_VERSION, distTags: { latest: '0.0.1' } } }
  });
  const result = h.approve({});
  assert.equal(result.state, 'POSTCONDITION_MISMATCH');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
});

test('approve rejects a non-string Stage ID: exactly one Stage ID per call, bulk stays unsupported', () => {
  const h = buildHarness();
  const result = h.approve({ stageId: ['stage-0001-fake', 'stage-0002-fake'] as unknown as string });
  assert.equal(result.state, 'USAGE_REJECTED');
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.equal(h.stage.calls.approve.length, 0);
});

// ---------------------------------------------------------------------------
// Reject (FR-18)
// ---------------------------------------------------------------------------

test('reject requires its OWN destructive confirmation and stops before the write without it', () => {
  const h = buildHarness();
  const result = h.reject({ confirmations: {} });
  assert.equal(result.state, 'NEEDS_USER_ACTION');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(h.stage.calls.reject.length, 0);
});

test('reject with its own destructive confirmation completes and verifies the result', () => {
  const h = buildHarness();
  const result = h.reject({});
  assert.equal(result.state, 'REJECTED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(h.stage.calls.reject.length, 1);
});

test('reject outcome unavailable becomes UNKNOWN_OUTCOME', () => {
  const h = buildHarness({ stageConfig: { rejectUnavailable: ['stage-0001-fake'] } });
  const result = h.reject({});
  assert.equal(result.state, 'UNKNOWN_OUTCOME');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
});

// ---------------------------------------------------------------------------
// List / inspect (FR-18, read-only)
// ---------------------------------------------------------------------------

test('list executes the injected boundary and returns verified Stage records', () => {
  const h = buildHarness();
  const result = h.list({});
  assert.equal(result.state, 'LISTED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(h.stage.calls.list.length, 1);
  assert.ok(result.records && result.records.length >= 1);
  for (const record of result.records) {
    assert.equal(typeof record.stageId, 'string');
    assert.ok(record.stageId.length > 0);
    assert.ok(record.packageName.length > 0);
    assert.ok(record.packageVersion.length > 0);
  }
});

test('list rejects sentinel-bearing fields before the boundary call', () => {
  const h = buildHarness();
  const result = h.list({ listRequest: { account: `acct-${SENTINEL_PLACEHOLDER()}` } });
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(h.stage.calls.list.length, 0);
});

test('list maps a boundary failure to FAILED exit 1 (read-only, no unresolved-outcome semantics)', () => {
  const h = buildHarness({ stageConfig: { listError: new Error('native list refused') } });
  const result = h.list({});
  assert.equal(result.state, 'FAILED');
  assert.equal(result.exitCode, EXIT_CODES.operationalFailure);
});

test('list maps a malformed boundary record set to FAILED exit 1', () => {
  const h = buildHarness({
    stageConfig: { listRespond: () => [{ stageId: '', packageName: 'p', packageVersion: 'v' }] }
  });
  const result = h.list({});
  assert.equal(result.state, 'FAILED');
  assert.equal(result.exitCode, EXIT_CODES.operationalFailure);
});

test('inspect executes the injected boundary and returns the verified record', () => {
  const h = buildHarness();
  const result = h.inspect({});
  assert.equal(result.state, 'INSPECTED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(h.stage.calls.inspect.length, 1);
  assert.ok(result.records && result.records[0]);
  assert.equal(result.records[0].stageId, 'stage-0001-fake');
});

test('inspect rejects a sentinel-bearing Stage ID before the boundary call', () => {
  const h = buildHarness();
  const result = h.inspect({ stageId: `stage-${SENTINEL_PLACEHOLDER()}` });
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(h.stage.calls.inspect.length, 0);
});

test('inspect maps an unknown Stage ID (boundary contract violation) to FAILED exit 1', () => {
  const h = buildHarness();
  const result = h.inspect({ stageId: 'stage-does-not-exist' });
  assert.equal(result.state, 'FAILED');
  assert.equal(result.exitCode, EXIT_CODES.operationalFailure);
});

test('inspect maps a malformed boundary record to FAILED exit 1', () => {
  const h = buildHarness({
    stageConfig: { inspectRespond: () => ({ stageId: 'stage-0001-fake', packageName: '', packageVersion: '' }) }
  });
  const result = h.inspect({});
  assert.equal(result.state, 'FAILED');
  assert.equal(result.exitCode, EXIT_CODES.operationalFailure);
});

// ---------------------------------------------------------------------------
// Download (FR-18, read-only)
// ---------------------------------------------------------------------------

test('download executes the injected boundary and returns the verified descriptor', () => {
  const h = buildHarness({
    stageConfig: {
      downloadRespond: (stageId) => ({
        stageId,
        packageName: PACKAGE_NAME,
        packageVersion: PACKAGE_VERSION,
        filename: `${PACKAGE_NAME}-${PACKAGE_VERSION}.tgz`,
        size: 903,
        integrity: 'sha512-abc',
        shasum: 'c8a48ff',
        entryCount: 3
      })
    }
  });
  const result = h.download({});
  assert.equal(result.state, 'DOWNLOADED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(h.stage.calls.download.length, 1);
  assert.ok(result.download);
  assert.equal(result.download.packageVersion, PACKAGE_VERSION);
  assert.equal(result.download.size, 903);
  assert.equal(result.download.entryCount, 3);
});

test('download rejects a sentinel-bearing Stage ID before the boundary call', () => {
  const h = buildHarness();
  const result = h.download({ stageId: `stage-${SENTINEL_PLACEHOLDER()}` });
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(h.stage.calls.download.length, 0);
});

test('download maps an unknown Stage ID to FAILED exit 1 (read-only)', () => {
  const h = buildHarness();
  const result = h.download({ stageId: 'stage-does-not-exist' });
  assert.equal(result.state, 'FAILED');
  assert.equal(result.exitCode, EXIT_CODES.operationalFailure);
});

test('download maps a malformed descriptor to FAILED exit 1', () => {
  const h = buildHarness({
    stageConfig: { downloadRespond: (stageId) => ({ stageId, packageName: '', packageVersion: '', filename: '' }) }
  });
  const result = h.download({});
  assert.equal(result.state, 'FAILED');
  assert.equal(result.exitCode, EXIT_CODES.operationalFailure);
});

// ---------------------------------------------------------------------------
// Approve/reject result verification branches
// ---------------------------------------------------------------------------

test('approve result that does not echo the Stage ID becomes UNKNOWN_OUTCOME', () => {
  const h = buildHarness({
    stageConfig: { approveRespond: () => ({ stageId: 'stage-other' }) }
  });
  const result = h.approve({});
  assert.equal(result.state, 'UNKNOWN_OUTCOME');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
});

test('approve confirmed failure maps to FAILED exit 1', () => {
  const h = buildHarness({ stageConfig: { approveFailed: ['stage-0001-fake'] } });
  const result = h.approve({});
  assert.equal(result.state, 'FAILED');
  assert.equal(result.exitCode, EXIT_CODES.operationalFailure);
});

test('reject confirmed failure maps to FAILED exit 1', () => {
  const h = buildHarness({ stageConfig: { rejectFailed: ['stage-0001-fake'] } });
  const result = h.reject({});
  assert.equal(result.state, 'FAILED');
  assert.equal(result.exitCode, EXIT_CODES.operationalFailure);
});

test('reject result that does not echo the Stage ID becomes UNKNOWN_OUTCOME', () => {
  const h = buildHarness({
    stageConfig: { rejectRespond: () => ({ stageId: 'stage-other' }) }
  });
  const result = h.reject({});
  assert.equal(result.state, 'UNKNOWN_OUTCOME');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
});

// ---------------------------------------------------------------------------
// Placeholder gate hardening (review minors)
// ---------------------------------------------------------------------------

test('placeholder gate requires a target npm version and fails closed without one', () => {
  const result = evaluatePlaceholderEvidence(
    [{ npmVersion: '1.0.0', evidenceSource: 'x', testRecord: 'y', consequence: 'z', publicPlaceholderObserved: false }],
    undefined as unknown as string
  );
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
    assert.match(result.error, /targetNpmVersion/);
  }
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function SENTINEL_PLACEHOLDER(): string {
  return 'sk-security-secret0123456789';
}
