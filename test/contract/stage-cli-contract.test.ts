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
  type StageEdgeDeps,
  type StageRequestOverride
} from '../../src/stage-edge.js';
import { BULK_APPROVAL_STATUS } from '../../src/stage-workflow.js';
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

// Contract coverage for the C-11 CLI wiring. The pure stage workflows already
// have heavy coverage elsewhere; these cases prove the edge builds a valid
// request, keeps the recording/trapping boundary honest, renders the workflow
// state, propagates its exit code, and never claims a real Stage/Registry write.

const STAGE_ID = 'stage-cli-0001';

interface Harness {
  context: RouteContext;
  calls: string[];
  stage: StrictStageBoundary;
  registry: StrictRegistryBoundary;
  args: readonly string[];
  runRoute(): RouteResult;
}

function stageArgs(operation: 'list' | 'inspect' | 'download' | 'approve' | 'reject', stageId = STAGE_ID): string[] {
  if (operation === 'list') return ['stage', 'list'];
  return ['stage', operation, stageId];
}

function harness(
  operation: 'list' | 'inspect' | 'download' | 'approve' | 'reject',
  request: StageRequestOverride = {},
  deps: Partial<StageEdgeDeps> = {},
  stageId = STAGE_ID,
  args?: readonly string[]
): Harness {
  const fixture = freezeCandidate();
  const stage = createStrictStageBoundary({
    seedPublishedStageIds: [stageId],
    defaultReadDigest: fixture.candidate.digest
  });
  const registry = createStrictRegistryBoundary({
    defaultMetadata: { version: PACKAGE_VERSION, distTags: { latest: PACKAGE_VERSION } },
    defaultTarballHex: fixture.candidate.digest.slice('sha256:'.length)
  });
  const calls: string[] = [];
  const boundaries = {
    stage,
    registry,
    fs: fixture.fs,
    clock: new FakeStageClock()
  };
  const contextRequest: StageRequestOverride = {
    runId: 'run-stage-cli-contract',
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    registryUrl: REGISTRY_URL,
    account: ACCOUNT,
    targetNpmVersion: NPM_VERSION,
    manifestHash: MANIFEST_HASH,
    candidate: fixture.candidate,
    approvedDigest: fixture.candidate.digest,
    boundaries,
    ...request
  };
  const argv = args ?? stageArgs(operation, stageId);
  const edgeDeps: StageEdgeDeps = { ...deps, request: contextRequest, calls };
  let context: RouteContext;
  if (operation === 'list') context = createStageListRouteContext(argv, edgeDeps);
  else if (operation === 'inspect') context = createStageInspectRouteContext(argv, edgeDeps);
  else if (operation === 'download') context = createStageDownloadRouteContext(argv, edgeDeps);
  else if (operation === 'approve') context = createStageApproveRouteContext(argv, edgeDeps);
  else context = createStageRejectRouteContext(argv, edgeDeps);
  return {
    context,
    calls,
    stage,
    registry,
    args: argv,
    runRoute: () => routeCommand(argv, context)
  };
}

test('stage list drives the injected recording boundary and stays read-only', () => {
  const h = harness('list', { listRequest: {} });
  const result = h.context.stageResult;
  assert.ok(result, 'edge must precompute a stage report');
  assert.equal(result.operation, 'list');
  assert.equal(result.state, 'LISTED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(h.stage.calls.list.length, 1);
  assert.equal(h.stage.calls.approve.length, 0);
  assert.equal(h.stage.calls.reject.length, 0);
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0]?.stageId, STAGE_ID);
  assert.equal(result.writeAttempts, 0);
  assert.equal(result.realWrite, 'NONE');
  assert.equal(result.manualGate, 'PENDING');
  assert.equal(result.bulkApproval, BULK_APPROVAL_STATUS);

  const routed = h.runRoute();
  assert.equal(routed.exitCode, EXIT_CODES.success);
  assert.equal(routed.stderr, '');
  assert.match(routed.stdout, /STAGE LIST RECORDING RESULT: state=LISTED exitCode=0/);
  assert.match(routed.stdout, /records=1/);
  assert.match(routed.stdout, /realWrite=NONE/);
  assert.match(routed.stdout, /bulkApproval=experimental-only-unsupported/);
});

test('stage list degrades to FAILED when the native listing is unavailable', () => {
  const h = harness('list', {
    boundaries: {
      stage: createStrictStageBoundary({ listError: new Error('STRICT STAGE FAKE: native list refused') })
    }
  });
  const result = h.context.stageResult;
  assert.ok(result);
  assert.equal(result.state, 'FAILED');
  assert.equal(result.exitCode, EXIT_CODES.operationalFailure);
  assert.match(result.message, /STAGE LIST FAILED/);
  const routed = h.runRoute();
  assert.equal(routed.exitCode, EXIT_CODES.operationalFailure);
  assert.match(routed.stdout, /state=FAILED/);
  assert.equal(routed.stderr, '');
});

test('stage inspect verifies the echoed Stage ID from the injected boundary', () => {
  const h = harness('inspect', { stageId: STAGE_ID });
  const result = h.context.stageResult;
  assert.ok(result);
  assert.equal(result.state, 'INSPECTED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.deepEqual(h.stage.calls.inspect, [STAGE_ID]);
  assert.equal(result.stageId, STAGE_ID);
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0]?.stageId, STAGE_ID);
  const routed = h.runRoute();
  assert.match(routed.stdout, /STAGE INSPECT RECORDING RESULT: state=INSPECTED/);
  assert.match(routed.stdout, /stageId=stage-cli-0001/);
  assert.equal(routed.exitCode, EXIT_CODES.success);
});

test('stage inspect degrades to FAILED on a mis-echoed or refused record', () => {
  const h = harness('inspect', {
    stageId: STAGE_ID,
    boundaries: {
      stage: createStrictStageBoundary({
        seedPublishedStageIds: [STAGE_ID],
        inspectRespond: () => ({ stageId: 'stage-other', packageName: 'pkg', packageVersion: '1.0.0' })
      })
    }
  });
  assert.equal(h.context.stageResult?.state, 'FAILED');
  assert.equal(h.context.stageResult?.exitCode, EXIT_CODES.operationalFailure);
  assert.equal(h.runRoute().exitCode, EXIT_CODES.operationalFailure);
});

test('stage approve without the summary confirmation stops with the full six-field record and zero write', () => {
  const h = harness('approve', { stageId: STAGE_ID, confirmations: {} });
  const result = h.context.stageResult;
  assert.ok(result);
  assert.equal(result.state, 'NEEDS_USER_ACTION');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(h.stage.calls.approve.length, 0);
  assert.deepEqual(h.stage.calls.readArtifact, [STAGE_ID]);
  assert.equal(result.writeAttempts, 0);
  assert.equal(result.realWrite, 'NONE');
  assert.equal(result.manualGate, 'PENDING');

  const record = result.approvalRecord;
  assert.ok(record, 'the full confirmation record must be precomputed');
  assert.deepEqual(Object.keys(record).sort(), [
    'manifestHash', 'packageName', 'packageVersion', 'stageId', 'tarballHash', 'targetAccount'
  ]);
  for (const value of Object.values(record)) assert.match(String(value), /\S/);
  assert.equal(record.stageId, STAGE_ID);
  for (const field of ['package', 'version', 'stageId', 'tarballHash', 'targetAccount', 'manifestHash']) {
    assert.match(result.message, new RegExp(field), field);
  }

  const routed = h.runRoute();
  assert.equal(routed.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(routed.stderr, '');
  assert.match(routed.stdout, /state=NEEDS_USER_ACTION/);
  assert.match(routed.stdout, /approvalRecord: packageName=.* packageVersion=.* stageId=.* tarballHash=.* targetAccount=.* manifestHash=/);
  assert.match(routed.stdout, /bulkApproval=experimental-only-unsupported/);
  assert.match(routed.stdout, /writeAttempts=0/);
});

test('stage approve with the summary confirmation reaches SUCCEEDED through the injected boundary', () => {
  const h = harness('approve', { stageId: STAGE_ID, confirmations: { approvalSummary: true } });
  const result = h.context.stageResult;
  assert.ok(result);
  assert.equal(result.state, 'SUCCEEDED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(h.stage.calls.approve.length, 1);
  assert.equal(h.stage.calls.approve[0]?.stageId, STAGE_ID);
  assert.equal(h.stage.calls.approve[0]?.record.stageId, STAGE_ID);
  assert.equal(h.registry.calls.metadata.length, 1);
  assert.equal(h.registry.calls.tarball.length, 1);
  assert.match(result.message, /APPROVED AND VERIFIED/);
  const routed = h.runRoute();
  assert.equal(routed.exitCode, EXIT_CODES.success);
  assert.match(routed.stdout, /state=SUCCEEDED/);
  assert.match(routed.stdout, /writeAttempts=1/);
  assert.match(routed.stdout, /audit: step=STAGE_APPROVED/);
});

test('stage approve rejects a bulk array of Stage IDs before any boundary', () => {
  const h = harness('approve', {
    stageId: ['stage-a', 'stage-b'] as unknown as string,
    confirmations: { approvalSummary: true }
  });
  const result = h.context.stageResult;
  assert.ok(result);
  assert.equal(result.state, 'USAGE_REJECTED');
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.match(result.message, /bulk approval is experimental-only-unsupported/);
  assert.equal(h.stage.calls.readArtifact.length, 0);
  assert.equal(h.stage.calls.approve.length, 0);
  assert.equal(h.runRoute().exitCode, EXIT_CODES.usageError);
});

test('stage reject requires its own destructive confirmation before any write', () => {
  const h = harness('reject', { stageId: STAGE_ID, confirmations: {} });
  const result = h.context.stageResult;
  assert.ok(result);
  assert.equal(result.state, 'NEEDS_USER_ACTION');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(h.stage.calls.reject.length, 0);
  assert.equal(result.writeAttempts, 0);
  assert.match(result.message, /DESTRUCTIVE-ACTION CONFIRMATION/);
  assert.match(result.message, /cannot be undone/);
  const routed = h.runRoute();
  assert.equal(routed.exitCode, EXIT_CODES.userActionRequired);
  assert.match(routed.stdout, /state=NEEDS_USER_ACTION/);
  assert.match(routed.stdout, /realWrite=NONE/);
});

test('stage reject with the separate destructive confirmation reaches REJECTED', () => {
  const h = harness('reject', { stageId: STAGE_ID, confirmations: { rejectDestructive: true } });
  const result = h.context.stageResult;
  assert.ok(result);
  assert.equal(result.state, 'REJECTED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.deepEqual(h.stage.calls.reject, [STAGE_ID]);
  assert.equal(h.stage.calls.approve.length, 0);
  const routed = h.runRoute();
  assert.equal(routed.exitCode, EXIT_CODES.success);
  assert.match(routed.stdout, /state=REJECTED/);
  assert.match(routed.stdout, /audit: step=STAGE_REJECTED/);
});

test('public-CLI defaults are recording-only: reads succeed, writes stay trapped', () => {
  const list = createStageListRouteContext(stageArgs('list'), { calls: [] });
  assert.equal(list.stageResult?.state, 'LISTED');
  assert.equal(list.stageResult?.records.length, 0);

  const inspect = createStageInspectRouteContext(stageArgs('inspect'), { calls: [] });
  assert.equal(inspect.stageResult?.state, 'INSPECTED');
  assert.equal(inspect.stageResult?.stageId, STAGE_ID);

  const approveCalls: string[] = [];
  const approve = createStageApproveRouteContext(stageArgs('approve'), { calls: approveCalls });
  assert.equal(approve.stageResult?.state, 'NEEDS_USER_ACTION');
  assert.equal(approve.stageResult?.exitCode, EXIT_CODES.userActionRequired);
  assert.ok(approve.stageResult?.approvalRecord);
  assert.ok(!approveCalls.includes('stage.approve'), approveCalls.join(','));

  const rejectCalls: string[] = [];
  const reject = createStageRejectRouteContext(stageArgs('reject'), { calls: rejectCalls });
  assert.equal(reject.stageResult?.state, 'NEEDS_USER_ACTION');
  assert.ok(!rejectCalls.includes('stage.reject'), rejectCalls.join(','));
});

test('hidden bare-word aliases route to the same pure stage workflows', () => {
  for (const op of ['inspect', 'approve', 'reject'] as const) {
    const args = [op, STAGE_ID];
    const h = harness(op, { stageId: STAGE_ID }, {}, STAGE_ID, args);
    const routed = h.runRoute();
    assert.equal(routed.exitCode, h.context.stageResult?.exitCode, op);
    assert.ok(!/UNSUPPORTED|UNKNOWN COMMAND/.test(routed.stdout + routed.stderr), op);
    assert.match(routed.stdout, new RegExp(`STAGE ${op.toUpperCase()} RECORDING RESULT:`), op);
  }
});

test('stage download is canonical-only: the bare `download` alias is unknown and reaches no boundary', () => {
  // `stage download <id>` routes through the pure read workflow.
  const h = harness('download', { stageId: STAGE_ID }, {}, STAGE_ID, ['stage', 'download', STAGE_ID]);
  const okRouted = h.runRoute();
  assert.match(okRouted.stdout, /STAGE DOWNLOAD RECORDING RESULT:/);
  // The bare `download <id>` shape has no registered alias, so it must fail
  // closed as an unknown command and never build a real download context.
  const bare = routeCommand(['download', STAGE_ID]);
  assert.match(bare.stdout + bare.stderr, /UNKNOWN COMMAND/);
  assert.doesNotMatch(bare.stdout, /STAGE DOWNLOAD/);
});

test('malformed arguments fail closed with a usage error and no boundary reach', () => {
  const bad: readonly string[][] = [
    ['stage'], ['stage', 'list', 'extra'],
    ['stage', 'inspect'], ['stage', 'approve'], ['stage', 'reject'],
    ['stage', 'inspect', '  '], ['stage', 'approve', '  '],
    ['inspect'], ['approve', ''], ['reject', 'a', 'b']
  ];
  for (const args of bad) {
    const routed = routeCommand(args);
    assert.equal(routed.exitCode, EXIT_CODES.usageError, JSON.stringify(args));
    assert.equal(routed.stdout, '', JSON.stringify(args));
    assert.match(routed.stderr, /USAGE ERROR|MISSING ARGUMENT|UNKNOWN COMMAND/, JSON.stringify(args));
  }
});

test('stage help shapes return canonical help and keep hidden aliases out of it', () => {
  for (const args of [
    ['stage', 'list', '--help'],
    ['stage', 'inspect', '--help'],
    ['stage', 'approve', '-h'],
    ['stage', 'reject', '--help'],
    ['inspect', '--help'],
    ['approve', '-h'],
    ['reject', '--help']
  ]) {
    const result = routeCommand(args);
    assert.equal(result.exitCode, EXIT_CODES.success, JSON.stringify(args));
    assert.match(result.stdout, /Commands:/, JSON.stringify(args));
    assert.doesNotMatch(result.stdout, /^- (inspect|approve|reject) \[/m, JSON.stringify(args));
  }
});

test('registry marks stage lifecycle commands available and keeps npm-exec catalog entries unsupported', () => {
  const shapes: Record<string, readonly string[]> = {
    'stage list': ['stage', 'list'],
    'stage inspect': ['stage', 'inspect', '<id>'],
    'stage download': ['stage', 'download', '<id>'],
    'stage approve': ['stage', 'approve', '<id>'],
    'stage reject': ['stage', 'reject', '<id>']
  };
  for (const [name, pattern] of Object.entries(shapes)) {
    const command = COMMANDS.find((candidate) => candidate.name === name);
    assert.ok(command, name);
    assert.equal(command.status, 'available', name);
    assert.deepEqual(command.pattern, pattern, name);
    assert.match(command.effects, /recording|no remote write/i, name);
    assert.doesNotMatch(command.effects, /none in this task/i, name);
  }
  for (const name of ['inspect', 'approve', 'reject']) {
    const command = COMMANDS.find((candidate) => candidate.name === name);
    assert.ok(command, name);
    assert.equal(command.status, 'available', name);
    assert.equal(command.hidden, true, name);
    assert.equal(command.canonicalName, `stage ${name}`, name);
  }
  // C-12 turned the bare `list` alias into the available hidden Trust list alias.
  const bareList = COMMANDS.find((candidate) => candidate.name === 'list');
  assert.equal(bareList?.status, 'available', 'bare list is the hidden Trust list alias as of C-12');
  assert.equal(bareList?.hidden, true, 'bare list stays hidden');
  assert.equal(bareList?.canonicalName, 'trust list');

  const help = renderHelp();
  for (const name of Object.keys(shapes)) {
    assert.match(help, new RegExp(`^- ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\[available\\]$`, 'm'), name);
  }
  for (const alias of ['inspect', 'approve', 'reject']) {
    assert.doesNotMatch(help, new RegExp(`^- ${alias} \\[`, 'm'), alias);
  }
  assert.match(help, /experimental-only-unsupported/);

  for (const id of ['npm-stage-list', 'npm-stage-inspect', 'npm-stage-approve', 'npm-stage-reject', 'npm-publish']) {
    const entry = NPM_COMMAND_CATALOG.find((candidate) => candidate.id === id);
    assert.ok(entry, id);
    assert.equal(entry.status, 'unsupported', id);
  }
});

test('report: injected records and approval fields are sanitized before rendering', () => {
  const sentinelRecord = {
    stageId: TEST_SENTINELS.openai,
    packageName: TEST_SENTINELS.github,
    packageVersion: '1.0.0',
    status: TEST_SENTINELS.jwt
  };
  const h = harness('list', {
    boundaries: {
      stage: createStrictStageBoundary({ listRespond: () => [sentinelRecord] })
    }
  });
  const routed = h.runRoute();
  assert.equal(routed.exitCode, EXIT_CODES.success);
  for (const sentinel of Object.values(TEST_SENTINELS)) {
    assert.ok(!routed.stdout.includes(sentinel), sentinel);
    assert.ok(!routed.stderr.includes(sentinel), sentinel);
  }
  assert.match(routed.stdout, /\[REDACTED\]/);

  const source = readFileSync(new URL('../../src/stage-edge.ts', import.meta.url), 'utf8');
  assert.match(source, /recording/i);
  assert.match(source, /trapping/i);
});
