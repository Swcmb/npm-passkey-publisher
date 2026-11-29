// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { routeCommand, type RouteContext } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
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

// E2E: spawned CLI truth plus in-process route rendering. Every path uses
// recording/trapping boundaries; NO real npm trust command, Registry write, or
// child-process npm invocation is reachable from any case in this file.

const CLI_PATH = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
const ROOT = fileURLToPath(new URL('../..', import.meta.url));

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

test('e2e help advertises the trust commands as available with recording-only effects', () => {
  const { status, stdout, stderr } = spawnCli(['--help']);
  assert.equal(status, 0);
  assert.equal(stderr, '');
  for (const name of ['trust apply <package>', 'trust list', 'trust verify <package>', 'trust revoke <package>']) {
    assert.match(stdout, new RegExp(`^- ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\[available\\]$`, 'm'), name);
  }
  for (const alias of ['list', 'revoke']) {
    assert.doesNotMatch(stdout, new RegExp(`^- ${alias} \\[`, 'm'), alias);
  }
});

test('e2e trust list routes through the real CLI with recording-only boundaries', () => {
  const listed = spawnCli(['trust', 'list']);
  assert.equal(listed.status, 0);
  assert.equal(listed.stderr, '');
  assert.match(listed.stdout, /TRUST LIST RECORDING RESULT: state=LISTED/);
  assert.match(listed.stdout, /realWrite=NONE/);
  assertNoSentinels(listed.stdout + listed.stderr);
});

test('e2e trust verify alias renders the real CLI trust list read', () => {
  const verified = spawnCli(['trust', 'verify', TRUST_PACKAGE]);
  assert.equal(verified.status, 0);
  assert.match(verified.stdout, /^TRUST LIST RECORDING RESULT: state=LISTED/m);
  assertNoSentinels(verified.stdout + verified.stderr);
});

test('e2e trust apply default stops at usage rejection with zero writes', () => {
  const applied = spawnCli(['trust', 'apply', TRUST_PACKAGE]);
  assert.equal(applied.status, EXIT_CODES.usageError);
  assert.match(applied.stdout, /stageOnlyTrust/);
  assert.match(applied.stdout, /realWrite=NONE/);
  assertNoSentinels(applied.stdout + applied.stderr);
});

test('e2e trust revoke default stops at usage rejection with zero writes', () => {
  const revoked = spawnCli(['trust', 'revoke', TRUST_PACKAGE]);
  assert.equal(revoked.status, EXIT_CODES.usageError);
  assert.match(revoked.stdout, /revokeDestructive/);
  assertNoSentinels(revoked.stdout + revoked.stderr);
});

test('e2e trust usage error for a malformed shape', () => {
  for (const args of [['trust', 'apply'], ['trust', 'verify'], ['trust', 'revoke']] as string[][]) {
    const result = spawnCli(args);
    assert.equal(result.status, EXIT_CODES.usageError, args.join(' '));
    assertNoSentinels(result.stdout + result.stderr);
  }
});

test('in-process trust apply happy path renders SUCCEEDED through an injected strict boundary', () => {
  const calls: string[] = [];
  const request: TrustRequestOverride = {
    packageName: TRUST_PACKAGE,
    account: TRUST_ACCOUNT,
    repository: TRUST_REPOSITORY,
    workflow: TRUST_WORKFLOW,
    trustPermission: 'stage-only',
    confirmations: { stageOnlyTrust: true },
    boundaries: {
      trust: createStrictTrustBoundary({ identity: { repository: TRUST_REPOSITORY, workflow: TRUST_WORKFLOW } }),
      clock: new FakeTrustClock()
    }
  };
  const context = createTrustApplyRouteContext(['trust', 'apply', TRUST_PACKAGE], { request, calls });
  const rendered = routeCommand(['trust', 'apply', TRUST_PACKAGE], context);
  assert.equal(rendered.exitCode, EXIT_CODES.success);
  assert.match(rendered.stdout, /state=SUCCEEDED/);
  assert.match(rendered.stdout, /realWrite=NONE/);
  assertNoSentinels(rendered.stdout + rendered.stderr);
});

test('in-process trust list/verify render their read-only states', () => {
  const listCtx: RouteContext = createTrustListRouteContext(['trust', 'list']);
  const listed = routeCommand(['trust', 'list'], listCtx);
  assert.equal(listed.exitCode, EXIT_CODES.success);
  const verifyCtx: RouteContext = createTrustVerifyRouteContext(['trust', 'verify', TRUST_PACKAGE]);
  const verified = routeCommand(['trust', 'verify', TRUST_PACKAGE], verifyCtx);
  assert.equal(verified.exitCode, EXIT_CODES.success);
  const revokeCtx: RouteContext = createTrustRevokeRouteContext(['trust', 'revoke', TRUST_PACKAGE], {
    request: { packageName: TRUST_PACKAGE, account: TRUST_ACCOUNT, confirmations: { revokeDestructive: true } }
  });
  const revoked = routeCommand(['trust', 'revoke', TRUST_PACKAGE], revokeCtx);
  assert.equal(revoked.exitCode, EXIT_CODES.policyBlock);
});
