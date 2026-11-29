// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { routeCommand, type RouteContext } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { NPM_COMMAND_CATALOG } from '../../src/npm-exec.js';
import {
  createTrustApplyRouteContext,
  createTrustListRouteContext,
  createTrustRevokeRouteContext,
  createTrustVerifyRouteContext,
  type TrustRequestOverride
} from '../../src/trust-edge.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';
import { createStrictTrustBoundary, FakeTrustClock } from '../fakes/strict-trust-boundaries.js';
import {
  TRUST_ACCOUNT,
  TRUST_PACKAGE,
  TRUST_REPOSITORY,
  TRUST_WORKFLOW
} from '../fakes/trust-workflow-fixture.js';

// Security coverage for the C-12 CLI edge: sentinel-bearing input never reaches
// a boundary, trapping stand-ins prevent any real Trust write, and no
// process/network/filesystem-write surface is reachable from the new code.

function assertNoSentinels(text: string): void {
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    assert.ok(!text.includes(sentinel), `${label} sentinel leaked`);
  }
}

const sentinelValue = Object.values(TEST_SENTINELS)[0] as string;

function cliRoute(args: readonly string[], deps: Parameters<typeof createTrustListRouteContext>[1] = {}): RouteContext {
  if (args[0] === 'trust' && args[1] === 'list') return createTrustListRouteContext(args, deps);
  if (args[0] === 'trust' && args[1] === 'verify') return createTrustVerifyRouteContext(args, deps);
  if (args[0] === 'trust' && args[1] === 'apply') return createTrustApplyRouteContext(args, deps);
  if (args[0] === 'trust' && args[1] === 'revoke') return createTrustRevokeRouteContext(args, deps);
  return {};
}

test('a secret sentinel in a trust apply field is rejected before any boundary call', () => {
  const calls: string[] = [];
  const request: TrustRequestOverride = {
    packageName: sentinelValue,
    account: TRUST_ACCOUNT,
    repository: TRUST_REPOSITORY,
    workflow: TRUST_WORKFLOW,
    trustPermission: 'stage-only',
    confirmations: { stageOnlyTrust: true },
    boundaries: {
      trust: createStrictTrustBoundary(),
      clock: new FakeTrustClock()
    }
  };
  const context = createTrustApplyRouteContext(['trust', 'apply', TRUST_PACKAGE], { request, calls });
  assert.equal(context.trustInputsExitCode, EXIT_CODES.policyBlock);
  assert.match(context.trustInputsError ?? '', /\[REDACTED\]/);
  assert.deepEqual(calls, [], 'no boundary call may happen for sentinel-bearing input');
});

test('a secret sentinel in the package-name argument is rejected before any boundary call', () => {
  const calls: string[] = [];
  const context = createTrustVerifyRouteContext(['trust', 'verify', sentinelValue], { calls });
  assert.equal(context.trustInputsExitCode, EXIT_CODES.policyBlock);
  assert.match(context.trustInputsError ?? '', /\[REDACTED\]/);
  assert.deepEqual(calls, []);
});

test('the default trust apply edge traps the write and reports a redacted unknown outcome', () => {
  const calls: string[] = [];
  const request: TrustRequestOverride = {
    packageName: TRUST_PACKAGE,
    account: TRUST_ACCOUNT,
    repository: 'recording-org/recording-repo',
    workflow: 'recording-workflow.yml',
    trustPermission: 'stage-only',
    confirmations: { stageOnlyTrust: true }
  };
  const context = createTrustApplyRouteContext(['trust', 'apply', TRUST_PACKAGE], { request, calls });
  const result = context.trustResult;
  assert.ok(result);
  assert.equal(result.realWrite, 'NONE');
  assert.ok(calls.includes('trust.applyTrust'), 'the trapping boundary records, then traps');
  const rendered = routeCommand(['trust', 'apply', TRUST_PACKAGE], context);
  assertNoSentinels(rendered.stdout + rendered.stderr);
});

test('the default trust revoke edge never reaches a write boundary', () => {
  const calls: string[] = [];
  const request: TrustRequestOverride = {
    packageName: TRUST_PACKAGE,
    account: TRUST_ACCOUNT,
    confirmations: { revokeDestructive: true }
  };
  const context = createTrustRevokeRouteContext(['trust', 'revoke', TRUST_PACKAGE], { request, calls });
  assert.equal(context.trustResult?.state, 'BLOCKED_BY_POLICY');
  assert.equal(calls.includes('trust.revokeTrust'), false);
});

test('trust CLI source has no process, network, or filesystem-write surface', () => {
  const source = readFileSync(fileURLToPath(new URL('../../src/trust-edge.ts', import.meta.url)), 'utf8');
  for (const forbidden of [
    'spawn(', 'execFile(', 'fetch(', 'http.request(', "node:http", "from 'node:fs'", 'writeFile', 'node:child_process'
  ]) {
    assert.ok(!source.includes(forbidden), `unexpected side-effect surface: ${forbidden}`);
  }
});

test('trust npm-exec catalog stays unsupported so no native capability is claimed', () => {
  for (const id of ['npm-trust-apply', 'npm-trust-list', 'npm-trust-revoke']) {
    const entry = NPM_COMMAND_CATALOG.find((candidate) => candidate.id === id);
    assert.equal(entry?.status, 'unsupported', id);
  }
  assert.equal(NPM_COMMAND_CATALOG.some((entry) => entry.id === 'npm-trust-verify'), false);
});

test('trust help and usage never echo a raw package id', () => {
  const help = routeCommand(['trust', 'list', '--help']);
  assert.equal(help.exitCode, EXIT_CODES.success);
  assertNoSentinels(help.stdout + help.stderr);
  const usage = routeCommand(['trust', 'apply']);
  assert.equal(usage.exitCode, EXIT_CODES.usageError);
  assertNoSentinels(usage.stdout + usage.stderr);
});

test('a malformed trust record is rendered redacted without sentinel leakage', () => {
  const context = cliRoute(['trust', 'list']);
  const rendered = routeCommand(['trust', 'list'], context);
  assert.equal(rendered.exitCode, EXIT_CODES.success);
  assertNoSentinels(rendered.stdout + rendered.stderr);
});
