// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { COMMANDS, routeCommand, type RouteContext } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { NPM_COMMAND_CATALOG } from '../../src/npm-exec.js';
import {
  createPublishRouteContext,
  type PublishEdgeDeps
} from '../../src/publish-edge.js';
import type { StagePublishWorkflowRequest } from '../../src/stage-workflow.js';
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
  STAGE_EVIDENCE,
  STAGE_ONLY_EVIDENCE
} from '../fakes/stage-workflow-fixture.js';

// Contract coverage for the C-10 CLI wiring. The workflow core already has its
// own heavy tests; these cases prove the edge builds a valid request, keeps the
// recording boundary honest, and renders the workflow state without a real write.

const PACKAGE_DIR = '/fixture/publish-cli/pkg';

interface Harness {
  context: RouteContext;
  calls: string[];
  stage: ReturnType<typeof createStrictStageBoundary>;
  registry: ReturnType<typeof createStrictRegistryBoundary>;
  runRoute(): ReturnType<typeof routeCommand>;
}

function harness(
  mode: 'bootstrap' | 'stage' | 'direct',
  request: Partial<StagePublishWorkflowRequest> = {},
  deps: Partial<PublishEdgeDeps> = {}
): Harness {
  const fixture = freezeCandidate();
  const stage = createStrictStageBoundary({
    defaultReadDigest: fixture.candidate.digest,
    seedPublishedStageIds: ['stage-cli-0001']
  });
  const registry = createStrictRegistryBoundary({
    defaultMetadata: { version: PACKAGE_VERSION, distTags: { latest: PACKAGE_VERSION } },
    defaultTarballHex: fixture.candidate.digest.slice('sha256:'.length)
  });
  const calls: string[] = [];
  const edgeRequest: Partial<StagePublishWorkflowRequest> = {
    runId: 'run-publish-contract',
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    registryUrl: REGISTRY_URL,
    account: ACCOUNT,
    targetNpmVersion: NPM_VERSION,
    manifestHash: MANIFEST_HASH,
    candidate: fixture.candidate,
    approvedDigest: fixture.candidate.digest,
    boundaries: { stage, registry, fs: fixture.fs, clock: new FakeStageClock() },
    publishPathEvidence: [STAGE_EVIDENCE],
    ...request
  };
  const context = createPublishRouteContext(['publish', mode, PACKAGE_DIR], {
    ...deps,
    request: edgeRequest,
    calls
  });
  return {
    context,
    calls,
    stage,
    registry,
    runRoute: () => routeCommand(['publish', mode, PACKAGE_DIR], context)
  };
}

test('bootstrap: unverified placeholder stops with NEEDS_USER_ACTION and zero writes', () => {
  const h = harness('bootstrap', {
    firstStagePublish: true,
    placeholderEvidence: [],
    confirmations: {}
  });
  const result = h.context.publishResult;
  assert.ok(result, 'edge must precompute a publish report');
  assert.equal(result.state, 'NEEDS_USER_ACTION');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(h.stage.totalWriteCalls(), 0);
  assert.equal(h.calls.length, 0, 'no boundary was reached');
  assert.match(result.message, /PLACEHOLDER GATE UNVERIFIED/);

  const routed = h.runRoute();
  assert.equal(routed.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(routed.stderr, '');
  assert.match(routed.stdout, /PUBLISH BOOTSTRAP RECORDING RESULT: state=NEEDS_USER_ACTION/);
  assert.match(routed.stdout, /realWrite=NONE/);
  assert.match(routed.stdout, /manualGate=PENDING/);
});

test('bootstrap: verified placeholder evidence without confirmation presents the evidence consequence verbatim and writes nothing', () => {
  const h = harness('bootstrap', {
    firstStagePublish: true,
    placeholderEvidence: PLACEHOLDER_EVIDENCE,
    confirmations: {}
  });
  const result = h.context.publishResult;
  assert.ok(result);
  assert.equal(result.state, 'NEEDS_USER_ACTION');
  assert.equal(h.stage.totalWriteCalls(), 0);
  assert.equal(h.calls.length, 0);
  assert.match(result.message, /PLACEHOLDER CONSEQUENCE CONFIRMATION REQUIRED/);
  assert.ok(result.message.includes(PLACEHOLDER_EVIDENCE[0]?.consequence ?? ''));
  assert.ok(result.message.includes(PLACEHOLDER_EVIDENCE[0]?.evidenceSource ?? ''));
});

test('bootstrap: verified placeholder plus explicit confirmation reaches AWAITING_APPROVAL with the frozen digest bound', () => {
  const h = harness('bootstrap', {
    firstStagePublish: true,
    placeholderEvidence: PLACEHOLDER_EVIDENCE,
    confirmations: { placeholderConsequence: true }
  });
  const result = h.context.publishResult;
  assert.ok(result);
  assert.equal(result.state, 'AWAITING_APPROVAL');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(h.stage.totalWriteCalls(), 1);
  assert.equal(h.stage.calls.publish.length, 1);
  assert.equal(h.stage.calls.publish[0]?.request.artifactPath.endsWith('.tgz'), true);
  assert.equal(h.stage.calls.readArtifact.length, 1);
  assert.ok(result.stageId);
  assert.ok(result.approvalRecord);
  assert.equal(result.approvalRecord?.tarballHash, h.context.publishResult?.approvalRecord?.tarballHash);

  const routed = h.runRoute();
  assert.equal(routed.exitCode, EXIT_CODES.userActionRequired);
  assert.match(routed.stdout, /state=AWAITING_APPROVAL/);
  assert.match(routed.stdout, /writeAttempts=1/);
  assert.match(routed.stdout, /audit: step=CANDIDATE_VERIFIED/);
});

test('stage: first-stage publish defaults to the unverified-placeholder gate with no write', () => {
  const h = harness('stage', { firstStagePublish: true, placeholderEvidence: [] });
  assert.equal(h.context.publishResult?.state, 'NEEDS_USER_ACTION');
  assert.equal(h.stage.totalWriteCalls(), 0);
});

test('stage: subsequent stage publish uses the stage-first path and awaits approval', () => {
  const h = harness('stage', {
    firstStagePublish: false,
    placeholderEvidence: [],
    confirmations: {}
  });
  const result = h.context.publishResult;
  assert.ok(result);
  assert.equal(result.state, 'AWAITING_APPROVAL');
  assert.equal(h.stage.totalWriteCalls(), 1);
  assert.equal(h.stage.calls.publishDirect.length, 0);
});

test('direct: without the separate risk confirmation it stops before any write', () => {
  const h = harness('direct', {
    path: 'direct-first',
    firstStagePublish: false,
    confirmations: {}
  });
  const result = h.context.publishResult;
  assert.ok(result);
  assert.equal(result.state, 'NEEDS_USER_ACTION');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(h.stage.totalWriteCalls(), 0);
  assert.match(result.message, /DIRECT-FIRST REQUIRES USER ACTION/);
  assert.equal(h.registry.calls.metadata.length, 0);
});

test('direct: risk confirmation reaches the post-write registry read-back and verified success', () => {
  const h = harness('direct', {
    path: 'direct-first',
    firstStagePublish: false,
    confirmations: { directRisk: true }
  });
  const result = h.context.publishResult;
  assert.ok(result);
  assert.equal(result.state, 'SUCCEEDED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(h.stage.calls.publishDirect.length, 1);
  assert.equal(h.stage.calls.publish.length, 0);
  assert.equal(h.registry.calls.metadata.length, 1);
  assert.equal(h.registry.calls.tarball.length, 1);
  assert.match(result.message, /DIRECT PUBLISH VERIFIED/);
  const routed = h.runRoute();
  assert.equal(routed.exitCode, EXIT_CODES.success);
  assert.match(routed.stdout, /state=SUCCEEDED/);
});

test('direct: unavailable post-write read-back stays UNKNOWN_OUTCOME (exit 4) with exactly one write', () => {
  const fixture = freezeCandidate();
  const unavailable = createStrictRegistryBoundary({
    unavailableFor: [PACKAGE_NAME],
    defaultMetadata: { version: PACKAGE_VERSION, distTags: { latest: PACKAGE_VERSION } },
    defaultTarballHex: fixture.candidate.digest.slice('sha256:'.length)
  });
  const stage = createStrictStageBoundary({ defaultReadDigest: fixture.candidate.digest });
  const calls: string[] = [];
  const context = createPublishRouteContext(['publish', 'direct', PACKAGE_DIR], {
    calls,
    request: {
      candidate: fixture.candidate,
      approvedDigest: fixture.candidate.digest,
      boundaries: {
        stage,
        registry: unavailable,
        fs: fixture.fs,
        clock: new FakeStageClock()
      },
      runId: 'run-publish-unknown',
      packageName: PACKAGE_NAME,
      packageVersion: PACKAGE_VERSION,
      registryUrl: REGISTRY_URL,
      account: ACCOUNT,
      targetNpmVersion: NPM_VERSION,
      manifestHash: MANIFEST_HASH,
      publishPathEvidence: [STAGE_EVIDENCE],
      path: 'direct-first',
      firstStagePublish: false,
      confirmations: { directRisk: true }
    }
  });
  assert.equal(context.publishResult?.state, 'UNKNOWN_OUTCOME');
  assert.equal(context.publishResult?.exitCode, EXIT_CODES.userActionRequired);
  assert.match(context.publishResult?.message ?? '', /UNKNOWN OUTCOME/);
  assert.equal(stage.calls.publishDirect.length, 1);
  assert.equal(context.publishResult?.writeAttempts, 1);
  assert.deepEqual(calls, []);
});

test('direct: confirmed registry digest mismatch becomes POSTCONDITION_MISMATCH (exit 3) without retry', () => {
  const fixture = freezeCandidate();
  const stage = createStrictStageBoundary({ defaultReadDigest: fixture.candidate.digest });
  const registry = createStrictRegistryBoundary({
    defaultMetadata: { version: PACKAGE_VERSION, distTags: { latest: PACKAGE_VERSION } },
    defaultTarballHex: '9'.repeat(64)
  });
  const context = createPublishRouteContext(['publish', 'direct', PACKAGE_DIR], {
    request: {
      candidate: fixture.candidate,
      approvedDigest: fixture.candidate.digest,
      boundaries: { stage, registry, fs: fixture.fs, clock: new FakeStageClock() },
      runId: 'run-publish-mismatch',
      packageName: PACKAGE_NAME,
      packageVersion: PACKAGE_VERSION,
      registryUrl: REGISTRY_URL,
      account: ACCOUNT,
      targetNpmVersion: NPM_VERSION,
      manifestHash: MANIFEST_HASH,
      publishPathEvidence: [STAGE_EVIDENCE],
      path: 'direct-first',
      firstStagePublish: false,
      confirmations: { directRisk: true }
    }
  });
  assert.equal(context.publishResult?.state, 'POSTCONDITION_MISMATCH');
  assert.equal(context.publishResult?.exitCode, EXIT_CODES.policyBlock);
  assert.equal(stage.totalWriteCalls(), 1);
  assert.match(context.publishResult?.message ?? '', /POSTCONDITION MISMATCH/);
});

test('edge: unproven publish-path evidence blocks before the placeholder gate and before any write', () => {
  const h = harness('bootstrap', { publishPathEvidence: [], firstStagePublish: true });
  assert.equal(h.context.publishResult?.state, 'BLOCKED_BY_POLICY');
  assert.equal(h.context.publishResult?.exitCode, EXIT_CODES.policyBlock);
  assert.equal(h.stage.totalWriteCalls(), 0);
  assert.match(h.context.publishResult?.message ?? '', /EVIDENCE GATE BLOCKED/);
});

test('edge: stage-only evidence blocks the direct path before any write', () => {
  const h = harness('direct', {
    path: 'direct-first',
    firstStagePublish: false,
    publishPathEvidence: [STAGE_ONLY_EVIDENCE],
    confirmations: { directRisk: true }
  });
  assert.equal(h.context.publishResult?.state, 'BLOCKED_BY_POLICY');
  assert.equal(h.stage.totalWriteCalls(), 0);
});

test('edge: a tampered frozen candidate is rejected by digest re-hash before any boundary', () => {
  const fixture = freezeCandidate();
  fixture.fs.seedFile(fixture.candidate.artifactPath, 'TAMPERED-BYTES');
  const calls: string[] = [];
  const context = createPublishRouteContext(['publish', 'stage', PACKAGE_DIR], {
    calls,
    request: {
      candidate: fixture.candidate,
      approvedDigest: fixture.candidate.digest,
      boundaries: {
        stage: createStrictStageBoundary(),
        registry: createStrictRegistryBoundary(),
        fs: fixture.fs,
        clock: new FakeStageClock()
      },
      runId: 'run-publish-tampered',
      packageName: PACKAGE_NAME,
      packageVersion: PACKAGE_VERSION,
      registryUrl: REGISTRY_URL,
      account: ACCOUNT,
      targetNpmVersion: NPM_VERSION,
      manifestHash: MANIFEST_HASH,
      publishPathEvidence: [STAGE_EVIDENCE],
      firstStagePublish: false
    }
  });
  assert.equal(context.publishResult?.state, 'BLOCKED_BY_POLICY');
  assert.equal(calls.length, 0);
  assert.match(context.publishResult?.message ?? '', /FROZEN CANDIDATE TAMPERED|FROZEN CANDIDATE UNVERIFIABLE/);
});

test('edge: missing or malformed arguments fail closed with a usage error and no boundary reach', () => {
  for (const args of [['publish', 'bootstrap'], ['publish', 'stage', ''], ['publish', 'direct', 'a', 'b']]) {
    const context = createPublishRouteContext(args, { calls: [] });
    assert.equal(context.publishResult, undefined, JSON.stringify(args));
    assert.equal(context.publishInputsExitCode, EXIT_CODES.usageError, JSON.stringify(args));
    assert.match(context.publishInputsError ?? '', /USAGE ERROR/, JSON.stringify(args));
    const routed = routeCommand(args, context);
    assert.equal(routed.exitCode, EXIT_CODES.usageError, JSON.stringify(args));
    assert.equal(routed.stdout, '');
  }
});

test('registry: publish commands are available while npm-exec stage/publish catalog entries stay unsupported', () => {
  for (const name of ['publish bootstrap', 'publish stage', 'publish direct']) {
    const command = COMMANDS.find((candidate) => candidate.name === name);
    assert.ok(command, name);
    assert.equal(command.status, 'available', name);
    assert.equal(command.pattern.length, 3, name);
    assert.equal(command.pattern[2], '<dir>', name);
    assert.match(command.effects, /no remote write|recording/i, name);
    assert.doesNotMatch(command.effects, /none in this task/i, name);
  }
  for (const id of ['npm-publish', 'npm-stage-list', 'npm-stage-approve', 'npm-stage-reject']) {
    const entry = NPM_COMMAND_CATALOG.find((candidate) => candidate.id === id);
    assert.ok(entry, id);
    assert.equal(entry.status, 'unsupported', id);
  }
});

test('report: every rendered detail is redacted from the workflow result', () => {
  const h = harness('bootstrap', { firstStagePublish: true, placeholderEvidence: [] });
  const routed = h.runRoute();
  const serialized = routed.stdout + routed.stderr;
  for (const value of ['sk-security-secret', 'ghp_securitysecret', 'AIzaSyD-securitysecret']) {
    assert.ok(!serialized.includes(value), value);
  }
  assert.ok(!serialized.includes('/fixture/publish-cli/pkg'), 'raw package dir must not be echoed');
  assert.doesNotMatch(serialized, /\bpublish\s+--/i, 'rendered report must not expose an executable publish invocation');
  const source = readFileSync(new URL('../../src/publish-edge.ts', import.meta.url), 'utf8');
  assert.match(source, /recording/i);
});
