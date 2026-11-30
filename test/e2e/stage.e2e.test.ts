// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { routeCommand, type RouteContext } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import {
  createStageApproveRouteContext,
  createStageInspectRouteContext,
  createStageListRouteContext,
  createStageRejectRouteContext
} from '../../src/stage-edge.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';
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
  REGISTRY_URL
} from '../fakes/stage-workflow-fixture.js';

// E2E: spawned CLI truth plus in-process route rendering. Every path uses
// recording/trapping boundaries; NO real npm Stage command, Registry write, or
// child-process npm invocation is reachable from any case in this file.

const CLI_PATH = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const STAGE_ID = 'stage-e2e-0001';

function spawnCli(args: readonly string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, ['--import', 'tsx', CLI_PATH, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env }
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function assertNoSentinels(text: string): void {
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    assert.ok(!text.includes(sentinel), `${label} sentinel in CLI output`);
  }
}

test('e2e help advertises all stage lifecycle commands as available with recording-only effects', () => {
  const { status, stdout, stderr } = spawnCli(['--help']);
  assert.equal(status, 0);
  assert.equal(stderr, '');
  for (const name of ['stage list', 'stage inspect', 'stage download', 'stage approve', 'stage reject']) {
    assert.match(stdout, new RegExp(`^- ${name} \\[available\\]$`, 'm'), name);
  }
  for (const alias of ['inspect', 'approve', 'reject']) {
    assert.doesNotMatch(stdout, new RegExp(`^- ${alias} \\[`, 'm'), alias);
  }
  assert.match(stdout, /experimental-only-unsupported/);
  assert.match(stdout, /recording/i);
  assertNoSentinels(stdout + stderr);
});

test('e2e stage list and inspect are read-only and report recording-only results', () => {
  const listed = spawnCli(['stage', 'list']);
  assert.equal(listed.status, EXIT_CODES.success);
  assert.equal(listed.stderr, '');
  assert.match(listed.stdout, /STAGE LIST RECORDING RESULT: state=LISTED/);
  assert.match(listed.stdout, /records=0/);
  assert.match(listed.stdout, /writeAttempts=0/);
  assert.match(listed.stdout, /realWrite=NONE/);

  const inspected = spawnCli(['stage', 'inspect', STAGE_ID]);
  assert.equal(inspected.status, EXIT_CODES.success);
  assert.equal(inspected.stderr, '');
  assert.match(inspected.stdout, /STAGE INSPECT RECORDING RESULT: state=INSPECTED/);
  assert.match(inspected.stdout, new RegExp(`stageId=${STAGE_ID}`));
  assert.match(inspected.stdout, /realWrite=NONE/);

  const downloaded = spawnCli(['stage', 'download', STAGE_ID]);
  assert.equal(downloaded.status, EXIT_CODES.success);
  assert.equal(downloaded.stderr, '');
  assert.match(downloaded.stdout, /STAGE DOWNLOAD RECORDING RESULT: state=DOWNLOADED/);
  assert.match(downloaded.stdout, /download: packageName=/);
  assert.match(downloaded.stdout, new RegExp(`stageId=${STAGE_ID}`));
  assert.match(downloaded.stdout, /realWrite=NONE/);
  assertNoSentinels(
    listed.stdout + listed.stderr + inspected.stdout + inspected.stderr
    + downloaded.stdout + downloaded.stderr
  );
});

test('e2e stage approve stops at the full six-field summary before any write', () => {
  const { status, stdout, stderr } = spawnCli(['stage', 'approve', STAGE_ID]);
  assert.equal(status, EXIT_CODES.userActionRequired);
  assert.equal(stderr, '');
  assert.match(stdout, /STAGE APPROVE RECORDING RESULT: state=NEEDS_USER_ACTION/);
  assert.match(stdout, /APPROVAL CONFIRMATION REQUIRED/);
  assert.match(stdout, /approvalRecord: packageName=.* packageVersion=.* stageId=.* tarballHash=.* targetAccount=.* manifestHash=/);
  assert.match(stdout, /writeAttempts=0/);
  assert.match(stdout, /realWrite=NONE/);
  assert.match(stdout, /manualGate=PENDING/);
  assert.match(stdout, /bulkApproval=experimental-only-unsupported/);
  assertNoSentinels(stdout + stderr);
});

test('e2e stage reject requires its own destructive confirmation', () => {
  const { status, stdout, stderr } = spawnCli(['stage', 'reject', STAGE_ID]);
  assert.equal(status, EXIT_CODES.userActionRequired);
  assert.equal(stderr, '');
  assert.match(stdout, /STAGE REJECT RECORDING RESULT: state=NEEDS_USER_ACTION/);
  assert.match(stdout, /REJECT REQUIRES ITS OWN DESTRUCTIVE-ACTION CONFIRMATION/);
  assert.match(stdout, /writeAttempts=0/);
  assert.match(stdout, /realWrite=NONE/);
  assertNoSentinels(stdout + stderr);
});

test('e2e hidden aliases route without appearing in help', () => {
  for (const alias of ['inspect', 'approve', 'reject']) {
    const result = spawnCli([alias, STAGE_ID]);
    assert.ok(result.status === 0 || result.status === EXIT_CODES.userActionRequired, alias);
    assert.doesNotMatch(result.stdout + result.stderr, /UNSUPPORTED|UNKNOWN COMMAND/, alias);
    assertNoSentinels(result.stdout + result.stderr);
  }
});

test('e2e malformed and secret-bearing Stage IDs fail closed with redaction', () => {
  const missing = spawnCli(['stage', 'approve']);
  assert.equal(missing.status, EXIT_CODES.usageError);
  assert.match(missing.stderr, /USAGE ERROR|MISSING ARGUMENT/);

  const secret = spawnCli(['stage', 'reject', `/fixture/${TEST_SENTINELS.openai}`]);
  assert.equal(secret.status, EXIT_CODES.policyBlock);
  assert.equal(secret.stdout, '');
  assert.match(secret.stderr, /\[REDACTED\]/);
  assertNoSentinels(secret.stdout + secret.stderr);
});

interface InProcessHarness {
  stage: StrictStageBoundary;
  registry: StrictRegistryBoundary;
  context: RouteContext;
  args: readonly string[];
}

function approveHarness(confirmation: boolean): InProcessHarness {
  const fixture = freezeCandidate();
  const stage = createStrictStageBoundary({
    defaultReadDigest: fixture.candidate.digest,
    seedPublishedStageIds: [STAGE_ID]
  });
  const registry = createStrictRegistryBoundary({
    defaultMetadata: { version: PACKAGE_VERSION, distTags: { latest: PACKAGE_VERSION } },
    defaultTarballHex: fixture.candidate.digest.slice('sha256:'.length)
  });
  const args = ['stage', 'approve', STAGE_ID];
  const context = createStageApproveRouteContext(args, {
    request: {
      runId: 'run-stage-e2e',
      packageName: PACKAGE_NAME,
      packageVersion: PACKAGE_VERSION,
      registryUrl: REGISTRY_URL,
      account: ACCOUNT,
      targetNpmVersion: NPM_VERSION,
      manifestHash: MANIFEST_HASH,
      candidate: fixture.candidate,
      approvedDigest: fixture.candidate.digest,
      boundaries: { stage, registry, fs: fixture.fs, clock: new FakeStageClock() },
      stageId: STAGE_ID,
      confirmations: confirmation ? { approvalSummary: true } : {}
    }
  });
  return { stage, registry, context, args };
}

test('e2e in-process approve with the summary reaches SUCCEEDED through injected strict boundaries', () => {
  const h = approveHarness(true);
  const result = routeCommand(h.args, h.context);
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /state=SUCCEEDED/);
  assert.equal(h.stage.calls.approve.length, 1);
  assert.equal(h.stage.calls.approve[0]?.stageId, STAGE_ID);
  assert.equal(h.registry.calls.tarball.length, 1);
  assert.match(result.stdout, /writeAttempts=1/);
  assert.match(result.stdout, /realWrite=NONE/);
  assertNoSentinels(result.stdout + result.stderr);
});

test('e2e in-process reject with the separate confirmation reaches REJECTED per Stage ID', () => {
  const args = ['stage', 'reject', STAGE_ID];
  const stage = createStrictStageBoundary({ seedPublishedStageIds: [STAGE_ID] });
  const context = createStageRejectRouteContext(args, {
    request: {
      stageId: STAGE_ID,
      boundaries: { stage, clock: new FakeStageClock() },
      confirmations: { rejectDestructive: true }
    }
  });
  const result = routeCommand(args, context);
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /state=REJECTED/);
  assert.deepEqual(stage.calls.reject, [STAGE_ID]);
  assert.equal(stage.calls.approve.length, 0);
  assert.match(result.stdout, /realWrite=NONE/);
  assertNoSentinels(result.stdout + result.stderr);
});

test('e2e in-process inspect/list use injected strict boundaries without any write', () => {
  const fixture = freezeCandidate();
  const stage = createStrictStageBoundary({
    seedPublishedStageIds: [STAGE_ID],
    defaultReadDigest: fixture.candidate.digest
  });
  const listArgs = ['stage', 'list'];
  const listContext = createStageListRouteContext(listArgs, {
    request: { boundaries: { stage, clock: new FakeStageClock() } }
  });
  const listed = routeCommand(listArgs, listContext);
  assert.equal(listed.exitCode, EXIT_CODES.success);
  assert.equal(stage.calls.list.length, 1);

  const inspectArgs = ['stage', 'inspect', STAGE_ID];
  const inspectContext = createStageInspectRouteContext(inspectArgs, {
    request: { boundaries: { stage, clock: new FakeStageClock() } }
  });
  const inspected = routeCommand(inspectArgs, inspectContext);
  assert.equal(inspected.exitCode, EXIT_CODES.success);
  assert.deepEqual(stage.calls.inspect, [STAGE_ID]);
  assert.equal(stage.calls.approve.length, 0);
  assert.equal(stage.calls.reject.length, 0);
  assertNoSentinels(listed.stdout + inspected.stdout + listed.stderr + inspected.stderr);
});
