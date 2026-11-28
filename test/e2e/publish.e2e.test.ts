// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeCommand } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { createPublishRouteContext } from '../../src/publish-edge.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';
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

// E2E: spawned CLI truth plus in-process route rendering. Every path uses
// recording/trapping boundaries; NO real npm publish, registry write, or
// child-process npm command is reachable from any case in this file.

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

test('e2e help advertises all publish shapes as available with recording-only effects', () => {
  const { status, stdout, stderr } = spawnCli(['--help']);
  assert.equal(status, 0);
  assert.equal(stderr, '');
  for (const name of ['publish bootstrap', 'publish direct', 'publish stage']) {
    assert.match(stdout, new RegExp(`^- ${name} \\[available\\]$`, 'm'));
  }
  assert.match(stdout, /recording/i);
  assert.match(stdout, /no remote write/i);
  assertNoSentinels(stdout + stderr);
});

test('e2e publish bootstrap stops before any write when the placeholder consequence is unverified', () => {
  const { status, stdout, stderr } = spawnCli(['publish', 'bootstrap', '/fixture/e2e/pkg']);
  assert.equal(status, EXIT_CODES.userActionRequired);
  assert.equal(stderr, '');
  assert.match(stdout, /PUBLISH BOOTSTRAP RECORDING RESULT: state=NEEDS_USER_ACTION/);
  assert.match(stdout, /PLACEHOLDER GATE UNVERIFIED/);
  assert.match(stdout, /writeAttempts=0/);
  assert.match(stdout, /realWrite=NONE/);
  assert.match(stdout, /manualGate=PENDING/);
  assertNoSentinels(stdout + stderr);
});

test('e2e publish stage defaults to the first-stage gate with zero writes', () => {
  const { status, stdout, stderr } = spawnCli(['publish', 'stage', '/fixture/e2e/pkg']);
  assert.equal(status, EXIT_CODES.userActionRequired);
  assert.equal(stderr, '');
  assert.match(stdout, /PUBLISH STAGE RECORDING RESULT: state=NEEDS_USER_ACTION/);
  assert.match(stdout, /writeAttempts=0/);
});

test('e2e publish direct requires the separate risk confirmation before any write', () => {
  const { status, stdout, stderr } = spawnCli(['publish', 'direct', '/fixture/e2e/pkg']);
  assert.equal(status, EXIT_CODES.userActionRequired);
  assert.equal(stderr, '');
  assert.match(stdout, /PUBLISH DIRECT RECORDING RESULT: state=NEEDS_USER_ACTION/);
  assert.match(stdout, /DIRECT-FIRST REQUIRES USER ACTION/);
  assert.match(stdout, /writeAttempts=0/);
});

test('e2e publish shapes fail closed on missing and malformed arguments', () => {
  const directory = mkdtempSync(join(tmpdir(), 'npm-passkey-c10-e2e-'));
  try {
    const missing = spawnCli(['publish', 'bootstrap']);
    assert.equal(missing.status, EXIT_CODES.usageError);
    assert.equal(missing.stdout, '');
    assert.match(missing.stderr, /MISSING ARGUMENT: publish bootstrap/);

    const blank = spawnCli(['publish', 'stage', '  ']);
    assert.equal(blank.status, EXIT_CODES.usageError);
    assert.match(blank.stderr, /USAGE ERROR/);
    assert.equal(blank.stdout, '');

    const extra = spawnCli(['publish', 'direct', directory, 'unexpected']);
    assert.equal(extra.status, EXIT_CODES.usageError);
    assert.equal(extra.stdout, '');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('e2e publish rejects a secret-bearing package directory with redaction', () => {
  const result = spawnCli(['publish', 'bootstrap', `/fixture/${TEST_SENTINELS.openai}`]);
  assert.equal(result.status, EXIT_CODES.policyBlock);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /\[REDACTED\]/);
  assertNoSentinels(result.stdout + result.stderr);
});

test('e2e in-process route renders an injected verified publish result without a real write', () => {
  const fixture = freezeCandidate();
  const stage = createStrictStageBoundary({
    defaultReadDigest: fixture.candidate.digest,
    seedPublishedStageIds: ['stage-e2e-0001']
  });
  const registry = createStrictRegistryBoundary({
    defaultMetadata: { version: PACKAGE_VERSION, distTags: { latest: PACKAGE_VERSION } },
    defaultTarballHex: fixture.candidate.digest.slice('sha256:'.length)
  });
  const calls: string[] = [];
  const context = createPublishRouteContext(['publish', 'bootstrap', '/fixture/e2e/pkg'], {
    calls,
    request: {
      runId: 'run-publish-e2e',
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
      placeholderEvidence: PLACEHOLDER_EVIDENCE,
      confirmations: { placeholderConsequence: true },
      firstStagePublish: true
    }
  });
  const result = routeCommand(['publish', 'bootstrap', '/fixture/e2e/pkg'], context);
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.match(result.stdout, /state=AWAITING_APPROVAL/);
  assert.match(result.stdout, /writeAttempts=1/);
  assert.match(result.stdout, /realWrite=NONE/);
  assert.equal(stage.totalWriteCalls(), 1);
  assert.equal(stage.calls.publish[0]?.request.artifactPath, fixture.candidate.artifactPath);
  assert.ok(!existsSync(join(ROOT, 'node_modules', '.npm-passkey-real-write-probe')), 'no real write probe exists');
  assertNoSentinels(result.stdout + result.stderr);
});
