// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  COMMANDS,
  renderHelp,
  routeCommand,
  type RouteContext,
  type RouteResult
} from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { NPM_COMMAND_CATALOG } from '../../src/npm-exec.js';
import {
  createStageApproveRouteContext,
  createStageDownloadRouteContext,
  createStageInspectRouteContext,
  createStageListRouteContext,
  createStageRejectRouteContext,
  type StageRequestOverride
} from '../../src/stage-edge.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';
import { createStrictRegistryBoundary, createStrictStageBoundary } from '../fakes/strict-stage-boundaries.js';
import {
  ACCOUNT,
  freezeCandidate,
  MANIFEST_HASH,
  NPM_VERSION,
  PACKAGE_NAME,
  PACKAGE_VERSION,
  REGISTRY_URL
} from '../fakes/stage-workflow-fixture.js';

// Security coverage for the C-11 CLI edge: sentinel-bearing input never reaches
// a boundary, trapping stand-ins prevent any real Stage/Registry write, and no
// process/network/filesystem-write surface is reachable from the new code.

const STAGE_ID = 'stage-security-0001';

function assertNoSentinels(text: string): void {
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    assert.ok(!text.includes(sentinel), `${label} sentinel leaked`);
  }
}

function approveRequest(): { request: StageRequestOverride; fs: ReturnType<typeof freezeCandidate>['fs'] } {
  const fixture = freezeCandidate();
  return {
    fs: fixture.fs,
    request: {
      runId: 'run-stage-security',
      packageName: PACKAGE_NAME,
      packageVersion: PACKAGE_VERSION,
      registryUrl: REGISTRY_URL,
      account: ACCOUNT,
      targetNpmVersion: NPM_VERSION,
      manifestHash: MANIFEST_HASH,
      candidate: fixture.candidate,
      approvedDigest: fixture.candidate.digest,
      boundaries: {
        stage: createStrictStageBoundary({
          seedPublishedStageIds: [STAGE_ID],
          defaultReadDigest: fixture.candidate.digest
        }),
        registry: createStrictRegistryBoundary({
          defaultMetadata: { version: PACKAGE_VERSION, distTags: { latest: PACKAGE_VERSION } },
          defaultTarballHex: fixture.candidate.digest.slice('sha256:'.length)
        }),
        fs: fixture.fs
      }
    }
  };
}

function routed(args: readonly string[]): RouteResult {
  return routeCommand(args);
}

/** Mirrors runCli: build the stage edge context before routing. */
function cliRoute(args: readonly string[]): RouteResult {
  let context: RouteContext;
  if (args[0] === 'stage' && args[1] === 'list') {
    context = createStageListRouteContext(args);
  } else if ((args[0] === 'stage' && args[1] === 'inspect') || args[0] === 'inspect') {
    context = createStageInspectRouteContext(args);
  } else if (args[0] === 'stage' && args[1] === 'download') {
    context = createStageDownloadRouteContext(args);
  } else if ((args[0] === 'stage' && args[1] === 'approve') || args[0] === 'approve') {
    context = createStageApproveRouteContext(args);
  } else if ((args[0] === 'stage' && args[1] === 'reject') || args[0] === 'reject') {
    context = createStageRejectRouteContext(args);
  } else {
    context = {};
  }
  return routeCommand(args, context);
}

test('security: sentinel-bearing stage IDs are rejected before any boundary with redaction', () => {
  const shapes: Array<[string, (args: readonly string[], deps: { calls: string[] }) => unknown]> = [
    ['stage list', (args, deps) => createStageListRouteContext(args, deps)],
    ['stage inspect', (args, deps) => createStageInspectRouteContext(args, deps)],
    ['stage download', (args, deps) => createStageDownloadRouteContext(args, deps)],
    ['stage approve', (args, deps) => createStageApproveRouteContext(args, deps)],
    ['stage reject', (args, deps) => createStageRejectRouteContext(args, deps)]
  ];
  for (const [name, build] of shapes) {
    for (const sentinel of Object.values(TEST_SENTINELS)) {
      const args = name === 'stage list'
        ? ['stage', 'list']
        : [...name.split(' '), `/fixture/${sentinel}`];
      if (name === 'stage list') {
        const calls: string[] = [];
        const context = createStageListRouteContext(args, {
          calls,
          request: { listRequest: { packageName: sentinel } }
        });
        assert.equal(context.stageResult, undefined, name);
        assert.equal(context.stageInputsExitCode, EXIT_CODES.policyBlock, name);
        assert.deepEqual(calls, [], name);
        const result = routed(args);
        assert.equal(result.exitCode, EXIT_CODES.usageError);
        continue;
      }
      const calls: string[] = [];
      const context = build(args, { calls }) as { stageInputsError?: string; stageInputsExitCode?: number };
      assert.equal(context.stageInputsExitCode, EXIT_CODES.policyBlock, name);
      assert.match(context.stageInputsError ?? '', /\[REDACTED\]/, name);
      assert.deepEqual(calls, [], name);
      const result = cliRoute(args);
      assert.equal(result.exitCode, EXIT_CODES.policyBlock, name);
      assert.match(result.stderr, /\[REDACTED\]/, name);
      assertNoSentinels(result.stdout + result.stderr);
    }
  }
});

test('security: hidden alias IDs are also gated before any boundary', () => {
  for (const alias of ['inspect', 'approve', 'reject']) {
    for (const sentinel of [TEST_SENTINELS.github, TEST_SENTINELS.jwt]) {
      const args = [alias, sentinel];
      const result = cliRoute(args);
      assert.equal(result.exitCode, EXIT_CODES.policyBlock, alias);
      assert.match(result.stderr, /\[REDACTED\]/, alias);
      assertNoSentinels(result.stdout + result.stderr);
    }
  }
});

test('security: sentinel-bearing injected fields are rejected before any boundary', () => {
  const fields: Array<[string, (request: StageRequestOverride, value: string) => void]> = [
    ['runId', (r, v) => { r.runId = v; }],
    ['packageName', (r, v) => { r.packageName = v; }],
    ['packageVersion', (r, v) => { r.packageVersion = v; }],
    ['registryUrl', (r, v) => { r.registryUrl = v; }],
    ['account', (r, v) => { r.account = v; }],
    ['targetNpmVersion', (r, v) => { r.targetNpmVersion = v; }],
    ['manifestHash', (r, v) => { r.manifestHash = v; }],
    ['approvedDigest', (r, v) => { r.approvedDigest = v; }],
    ['stageId', (r, v) => { r.stageId = v; }],
    ['candidate.artifactPath', (r, v) => {
      const fixture = freezeCandidate();
      r.candidate = { ...fixture.candidate, artifactPath: v };
    }]
  ];
  for (const [field, patch] of fields) {
    const calls: string[] = [];
    const { request } = approveRequest();
    request.confirmations = { approvalSummary: true };
    patch(request, TEST_SENTINELS.openai);
    const context = createStageApproveRouteContext(['stage', 'approve', STAGE_ID], { calls, request });
    assert.equal(context.stageResult, undefined, field);
    assert.equal(context.stageInputsExitCode, EXIT_CODES.policyBlock, field);
    assert.match(context.stageInputsError ?? '', /\[REDACTED\]/, field);
    assert.deepEqual(calls, [], field);
    const result = routed(['stage', 'approve', STAGE_ID]);
    assertNoSentinels(result.stdout + result.stderr);
  }
});

test('security: default trapping boundaries cannot perform a real approve or reject', () => {
  const approveCalls: string[] = [];
  const { request, fs } = approveRequest();
  // Keep the injected candidate's own fs so digest re-hash succeeds; only the
  // stage/registry boundaries fall back to the edge's trapping stand-ins.
  request.boundaries = { fs };
  request.confirmations = { approvalSummary: true };
  const approve = createStageApproveRouteContext(['stage', 'approve', STAGE_ID], {
    calls: approveCalls,
    request
  });
  assert.equal(approve.stageResult?.state, 'UNKNOWN_OUTCOME');
  assert.equal(approve.stageResult?.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(approveCalls.filter((call) => call === 'stage.approve').length, 1, approveCalls.join(','));
  assert.equal(approve.stageResult?.writeAttempts, 1);
  assert.equal(approve.stageResult?.realWrite, 'NONE');
  const routedApprove = routeCommand(['stage', 'approve', STAGE_ID], approve);
  assert.match(routedApprove.stdout, /no real npm|no real .*write/i);
  assert.match(routedApprove.stdout, /manualGate=PENDING/);
  assertNoSentinels(routedApprove.stdout + routedApprove.stderr);

  const rejectCalls: string[] = [];
  const reject = createStageRejectRouteContext(['stage', 'reject', STAGE_ID], {
    calls: rejectCalls,
    request: { stageId: STAGE_ID, confirmations: { rejectDestructive: true } }
  });
  assert.equal(reject.stageResult?.state, 'UNKNOWN_OUTCOME');
  assert.equal(rejectCalls.filter((call) => call === 'stage.reject').length, 1, rejectCalls.join(','));
  assert.equal(reject.stageResult?.realWrite, 'NONE');
});

test('security: the stage edge and routes expose no process, network, or write-stream surface', () => {
  const sources = [
    readFileSync(new URL('../../src/stage-edge.ts', import.meta.url), 'utf8'),
    readFileSync(new URL('../../src/commands.ts', import.meta.url), 'utf8'),
    readFileSync(new URL('../../src/cli.ts', import.meta.url), 'utf8')
  ].join('\n');
  for (const forbidden of [
    'spawn(', 'execFile(', 'fetch(', 'https.request(', 'http.request(',
    'net.connect(', 'child_process', 'createWriteStream('
  ]) {
    assert.ok(!sources.includes(forbidden), `unexpected side-effect surface: ${forbidden}`);
  }
  const edgeSource = readFileSync(new URL('../../src/stage-edge.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(edgeSource, /from ['"]node:fs['"]/, 'stage edge must not import a filesystem writer');
  for (const command of COMMANDS) {
    if (!command.name.startsWith('stage ')) continue;
    assert.equal(command.status, 'available', command.name);
    // The opt-in REAL_STAGE read path is explicitly read-only and never a write;
    // approve/reject keep describing a trapping boundary. No stage command may
    // advertise a real Registry/Stage write.
    assert.doesNotMatch(command.effects, /real (npm|Registry) write/i, command.name);
    assert.doesNotMatch(command.effects, /real Stage write|native Stage write/i, command.name);
    if (command.name === 'stage list' || command.name === 'stage inspect') {
      assert.match(command.effects, /read-only/i, command.name);
      assert.match(command.effects, /NPM_PASSKEY_REAL_STAGE=1/, command.name);
      assert.match(command.effects, /writes stay a manual gate/i, command.name);
    }
  }
  for (const id of ['npm-stage-list', 'npm-stage-inspect', 'npm-stage-approve', 'npm-stage-reject']) {
    const entry = NPM_COMMAND_CATALOG.find((candidate) => candidate.id === id);
    assert.equal(entry?.status, 'unsupported', id);
  }
});

test('security: help and usage errors never echo raw Stage IDs or hidden aliases', () => {
  const help = renderHelp();
  for (const alias of ['inspect', 'approve', 'reject']) {
    assert.doesNotMatch(help, new RegExp(`^- ${alias} \\[`, 'm'), alias);
  }
  assert.match(help, /experimental-only-unsupported/);

  const stageId = 'stage-do-not-echo-1234';
  for (const args of [
    ['stage', 'inspect', stageId],
    ['stage', 'approve', stageId],
    ['stage', 'reject', stageId],
    ['inspect', stageId],
    ['approve', stageId],
    ['reject', stageId]
  ]) {
    const result = routed(args);
    assert.ok(!(result.stdout + result.stderr).includes(stageId), JSON.stringify(args));
  }
});

test('security: an injected malformed record is redacted instead of echoed verbatim', () => {
  const stage = createStrictStageBoundary({
    listRespond: () => [{
      stageId: TEST_SENTINELS.github,
      packageName: TEST_SENTINELS.aws,
      packageVersion: '1.0.0'
    }]
  });
  const context = createStageListRouteContext(['stage', 'list'], {
    request: { boundaries: { stage } }
  });
  const result = routeCommand(['stage', 'list'], context);
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /\[REDACTED\]/);
  assertNoSentinels(result.stdout + result.stderr);
});
