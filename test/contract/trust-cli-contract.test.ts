// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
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
  createTrustApplyRouteContext,
  createTrustListRouteContext,
  createTrustRevokeRouteContext,
  createTrustVerifyRouteContext,
  type TrustEdgeDeps,
  type TrustRequestOverride
} from '../../src/trust-edge.js';
import { createStrictTrustBoundary, FakeTrustClock } from '../fakes/strict-trust-boundaries.js';
import {
  TRUST_ACCOUNT,
  TRUST_PACKAGE,
  TRUST_REPOSITORY,
  TRUST_WORKFLOW
} from '../fakes/trust-workflow-fixture.js';

// Contract coverage for the C-12 CLI wiring. The pure trust workflows already
// have heavy coverage elsewhere; these cases prove the edge builds a valid
// request, keeps the recording/trapping boundary honest, renders the workflow
// state, propagates its exit code, and never claims a real Trust/Registry write.

type Op = 'apply' | 'list' | 'verify' | 'revoke';

interface Harness {
  context: RouteContext;
  calls: string[];
  args: readonly string[];
  runRoute(): RouteResult;
}

function trustArgs(op: Op, pkg = TRUST_PACKAGE): string[] {
  if (op === 'list') return ['trust', 'list'];
  return ['trust', op, pkg];
}

function harness(op: Op, request: TrustRequestOverride = {}, pkg = TRUST_PACKAGE): Harness {
  const calls: string[] = [];
  const argv = trustArgs(op, pkg);
  const deps: TrustEdgeDeps = { request, calls };
  let context: RouteContext;
  if (op === 'list') context = createTrustListRouteContext(argv, deps);
  else if (op === 'verify') context = createTrustVerifyRouteContext(argv, deps);
  else if (op === 'apply') context = createTrustApplyRouteContext(argv, deps);
  else context = createTrustRevokeRouteContext(argv, deps);
  return { context, calls, args: argv, runRoute: () => routeCommand(argv, context) };
}

/** Happy-path request wired to an ACTIVE strict fake that accepts the write. */
function applyHappyRequest(): TrustRequestOverride {
  return {
    packageName: TRUST_PACKAGE,
    account: TRUST_ACCOUNT,
    repository: TRUST_REPOSITORY,
    workflow: TRUST_WORKFLOW,
    trustPermission: 'stage-only',
    confirmations: { stageOnlyTrust: true },
    boundaries: {
      trust: createStrictTrustBoundary({
        identity: { repository: TRUST_REPOSITORY, workflow: TRUST_WORKFLOW }
      }),
      clock: new FakeTrustClock()
    }
  };
}

test('trust list drives the recording boundary and stays read-only', () => {
  const h = harness('list');
  const result = h.context.trustResult;
  assert.ok(result, 'edge must precompute a trust report');
  assert.equal(result.operation, 'list');
  assert.equal(result.state, 'LISTED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(result.realWrite, 'NONE');
  assert.equal(result.manualGate, 'PENDING');
  assert.equal(result.writeAttempts, 0);
  assert.ok(h.calls.includes('trust.listTrustEntries'));

  const rendered = h.runRoute();
  assert.equal(rendered.exitCode, EXIT_CODES.success);
  assert.match(rendered.stdout, /TRUST LIST RECORDING RESULT: state=LISTED/);
  assert.match(rendered.stdout, /realWrite=NONE/);
});

test('trust verify alias renders the trust list read boundary', () => {
  const calls: string[] = [];
  const context = createTrustListRouteContext(['trust', 'list'], { calls });
  const rendered = routeCommand(['trust', 'verify', TRUST_PACKAGE], context);
  assert.equal(rendered.exitCode, EXIT_CODES.success);
  assert.match(rendered.stdout, /^TRUST LIST RECORDING RESULT: state=LISTED/m);
  assert.ok(calls.includes('trust.listTrustEntries'));
});

test('trust verify reports the verified entry shape read-only', () => {
  const h = harness('verify');
  const result = h.context.trustResult;
  assert.ok(result);
  assert.equal(result.operation, 'verify');
  assert.equal(result.state, 'VERIFIED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(result.writeAttempts, 0);
  assert.ok(h.calls.includes('trust.verifyTrust'));
  const rendered = h.runRoute();
  assert.equal(rendered.exitCode, EXIT_CODES.success);
  assert.match(rendered.stdout, /state=VERIFIED/);
});

test('trust apply default requires explicit stage-only confirmation (usage rejected, zero writes)', () => {
  const h = harness('apply');
  const result = h.context.trustResult;
  assert.ok(result);
  assert.equal(result.operation, 'apply');
  assert.equal(result.state, 'USAGE_REJECTED');
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.equal(result.writeAttempts, 0);
  assert.ok(!h.calls.includes('trust.applyTrust'), 'no apply boundary call without confirmation');
  const rendered = h.runRoute();
  assert.equal(rendered.exitCode, EXIT_CODES.usageError);
  assert.match(rendered.stdout, /stageOnlyTrust/);
});

test('trust apply with explicit stage-only confirmation reaches a trapping boundary (unknown outcome, no real write)', () => {
  // Default recording boundary: preflight agrees, discovery empty, mutation traps.
  const h = harness('apply', {
    packageName: TRUST_PACKAGE,
    account: TRUST_ACCOUNT,
    repository: 'recording-org/recording-repo',
    workflow: 'recording-workflow.yml',
    trustPermission: 'stage-only',
    confirmations: { stageOnlyTrust: true }
  });
  const result = h.context.trustResult;
  assert.ok(result);
  assert.equal(result.state, 'UNKNOWN_OUTCOME');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(result.realWrite, 'NONE');
  assert.ok(h.calls.includes('trust.applyTrust'), 'the trapping boundary records the attempt');
});

test('trust apply happy path through an injected strict boundary stays recording-only and reports SUCCEEDED', () => {
  const h = harness('apply', applyHappyRequest());
  const result = h.context.trustResult;
  assert.ok(result);
  assert.equal(result.state, 'SUCCEEDED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(result.realWrite, 'NONE');
  assert.equal(result.manualGate, 'PENDING');
  assert.equal(result.writeAttempts, 1);
  assert.ok(result.generatedArguments, 'the generated argument vector is exposed for inspection');
  const serialized = JSON.stringify(result.generatedArguments);
  assert.ok(!serialized.includes('allow-publish'), 'no --allow-publish may ever be generated');
  assert.ok(!serialized.includes('--'), 'no flag of any kind may be generated for trust apply');
  assert.deepEqual(result.verified?.existingEntryCount, 0);
});

test('trust apply stops automatic mutation when multiple Trust entries conflict', () => {
  const h = harness('apply', {
    ...applyHappyRequest(),
    boundaries: {
      trust: createStrictTrustBoundary({
        identity: { repository: TRUST_REPOSITORY, workflow: TRUST_WORKFLOW },
        seedEntries: [
          { packageName: TRUST_PACKAGE, repository: TRUST_REPOSITORY, workflow: TRUST_WORKFLOW, entryId: 'e1' },
          { packageName: TRUST_PACKAGE, repository: 'other/repo', workflow: TRUST_WORKFLOW, entryId: 'e2' }
        ]
      }),
      clock: new FakeTrustClock()
    }
  });
  const result = h.context.trustResult;
  assert.ok(result);
  assert.equal(result.state, 'CONFLICT_STOP');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(result.mutationBlocked, true);
  assert.ok(result.findings.length >= 1);
  assert.equal(result.writeAttempts, 0);
});

test('trust apply blocks when a single existing Trust entry is present (never overwrites)', () => {
  const h = harness('apply', {
    ...applyHappyRequest(),
    boundaries: {
      trust: createStrictTrustBoundary({
        identity: { repository: TRUST_REPOSITORY, workflow: TRUST_WORKFLOW },
        seedEntries: [{ packageName: TRUST_PACKAGE, repository: TRUST_REPOSITORY, workflow: TRUST_WORKFLOW, entryId: 'e1' }]
      }),
      clock: new FakeTrustClock()
    }
  });
  const result = h.context.trustResult;
  assert.ok(result);
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(result.mutationBlocked, true);
  assert.equal(result.writeAttempts, 0);
});

test('trust revoke default requires its own destructive confirmation (usage rejected, zero writes)', () => {
  const h = harness('revoke');
  const result = h.context.trustResult;
  assert.ok(result);
  assert.equal(result.operation, 'revoke');
  assert.equal(result.state, 'USAGE_REJECTED');
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.ok(!h.calls.includes('trust.revokeTrust'));
});

test('trust revoke never mutates existing Trust (FR-19) even with destructive confirmation', () => {
  const h = harness('revoke', {
    packageName: TRUST_PACKAGE,
    account: TRUST_ACCOUNT,
    confirmations: { revokeDestructive: true },
    boundaries: {
      trust: createStrictTrustBoundary({
        identity: { repository: TRUST_REPOSITORY, workflow: TRUST_WORKFLOW },
        seedEntries: [{ packageName: TRUST_PACKAGE, repository: TRUST_REPOSITORY, workflow: TRUST_WORKFLOW, entryId: 'e1' }]
      }),
      clock: new FakeTrustClock()
    }
  });
  const result = h.context.trustResult;
  assert.ok(result);
  assert.equal(result.state, 'BLOCKED_BY_POLICY');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(result.mutationBlocked, true);
  assert.equal(h.calls.includes('trust.revokeTrust'), false, 'automated revoke must never reach the boundary');
});

test('trust apply/verify/revoke fail closed with a usage error on a malformed shape', () => {
  for (const args of [['trust', 'apply'], ['trust', 'verify'], ['trust', 'revoke']] as string[][]) {
    const result = routeCommand(args);
    assert.equal(result.exitCode, EXIT_CODES.usageError, args.join(' '));
  }
});

test('trust catalog entries stay unsupported in the npm-exec catalog (no native capability claimed)', () => {
  for (const id of ['npm-trust-apply', 'npm-trust-list', 'npm-trust-revoke']) {
    const entry = NPM_COMMAND_CATALOG.find((candidate) => candidate.id === id);
    assert.ok(entry, `missing catalog entry ${id}`);
    assert.equal(entry.status, 'unsupported', `${id} must stay unsupported`);
  }
  assert.equal(NPM_COMMAND_CATALOG.some((entry) => entry.id === 'npm-trust-verify'), false);
});

test('trust registry shapes are canonical available with accurate inputs and effects', () => {
  for (const name of ['trust apply <package>', 'trust list', 'trust verify <package>', 'trust revoke <package>']) {
    const command = COMMANDS.find((candidate) => candidate.name === name);
    assert.ok(command, `missing registry command ${name}`);
    assert.equal(command.status, 'available', name);
    assert.doesNotMatch(command.effects, /none in this task/i, name);
    assert.match(renderHelp(), new RegExp(`^- ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\[available\\]$`, 'm'));
  }
  for (const alias of ['list', 'revoke']) {
    const command = COMMANDS.find((candidate) => candidate.name === alias);
    assert.ok(command, `missing alias ${alias}`);
    assert.equal(command.hidden, true, alias);
    assert.doesNotMatch(renderHelp(), new RegExp(`^- ${alias} \\[`, 'm'), alias);
  }
});
