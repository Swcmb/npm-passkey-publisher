// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Contract tests for the `NPM_PASSKEY_REAL_STAGE` opt-in wiring.
 *
 * These stay hermetic: no node-pty child is launched. A local fake npm runner
 * feeds the real StageCliAdapter, which is then injected into the stage edge
 * exactly the way `src/cli.ts` does under `NPM_PASSKEY_REAL_STAGE=1`. This
 * proves the read-only list/inspect path runs through the real adapter while
 * every write stays unreachable (allowWrites:false + recording/trapping edge).
 * Real process execution is covered by the opt-in integration test.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { COMMANDS, routeCommand, type RouteContext, type RouteResult } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import type { NpmProcessCall, NpmProcessResult, NpmProcessRunner } from '../../src/npm-exec.js';
import { createStageCliAdapter } from '../../src/stage-cli-adapter.js';
import {
  createStageDownloadRouteContext,
  createStageInspectRouteContext,
  createStageListRouteContext
} from '../../src/stage-edge.js';

interface FakeRunner {
  calls: NpmProcessCall[];
  run: NpmProcessRunner;
}

function fakeRunner(stdout: string, exitCode = 0): FakeRunner {
  const calls: NpmProcessCall[] = [];
  const run: NpmProcessRunner = (args, env, options) => {
    calls.push({ command: 'npm', args: [...args], env: { ...env }, options });
    const result: NpmProcessResult = { stdout, stderr: '', exitCode };
    return result;
  };
  return { calls, run };
}

/** Build the real adapter the way cli.ts does, but with a hermetic runner. */
function realReadBoundary(runner: NpmProcessRunner) {
  return createStageCliAdapter({ runner, executionMode: 'real-local', allowWrites: false });
}

test('REAL_STAGE list drives a real-local npm stage list --json through the adapter', () => {
  const record = { id: 'stage-real-0001', packageName: 'left-pad', version: '1.3.0', status: 'staged' };
  const fake = fakeRunner(JSON.stringify([record]));
  const boundary = realReadBoundary(fake.run);
  const context: RouteContext = createStageListRouteContext(['stage', 'list'], {
    stageBoundary: boundary,
    executionMode: 'real-local'
  });

  const result = context.stageResult;
  assert.ok(result, 'edge must precompute a stage report');
  assert.equal(result.operation, 'list');
  assert.equal(result.state, 'LISTED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(result.executionMode, 'real-local');
  assert.equal(result.realWrite, 'NONE');
  assert.equal(result.manualGate, 'PENDING');
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0]?.stageId, 'stage-real-0001');
  assert.equal(result.records[0]?.packageName, 'left-pad');
  assert.match(result.note, /real-local read-only npm Stage boundary/);
  assert.doesNotMatch(result.note, /recording-only stand-in/);

  // The adapter ran exactly `npm stage list --json` through the injected runner
  // with the verified real-pty launcher descriptor (never a stubbed launcher).
  assert.deepEqual(boundary.calls, [['stage', 'list', '--json']]);
  assert.equal(fake.calls.length, 1);
  const call = fake.calls[0];
  assert.ok(call);
  assert.equal(call.options.launcher.kind, 'real-pty');
  assert.equal(call.options.launcher.verified, true);
  assert.deepEqual(call.options.brokerAutomation, {
    challengeInspection: false,
    providerSelection: false,
    authAutomation: false
  });

  const routed: RouteResult = routeCommand(['stage', 'list'], context);
  assert.equal(routed.exitCode, EXIT_CODES.success);
  assert.equal(routed.stderr, '');
  assert.match(routed.stdout, /STAGE LIST RECORDING RESULT: state=LISTED/);
  assert.match(routed.stdout, /executionMode=real-local/);
  assert.match(routed.stdout, /records=1/);
  assert.match(routed.stdout, /realWrite=NONE/);
});

test('REAL_STAGE inspect drives a real-local npm stage view --json through the adapter', () => {
  const stageId = 'stage-real-0002';
  const fake = fakeRunner(JSON.stringify({ id: stageId, packageName: 'left-pad', version: '1.3.0' }));
  const boundary = realReadBoundary(fake.run);
  const context = createStageInspectRouteContext(['stage', 'inspect', stageId], {
    stageBoundary: boundary,
    executionMode: 'real-local'
  });

  const result = context.stageResult;
  assert.ok(result);
  assert.equal(result.state, 'INSPECTED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(result.executionMode, 'real-local');
  assert.equal(result.stageId, stageId);
  assert.deepEqual(boundary.calls, [['stage', 'view', stageId, '--json']]);

  const routed = routeCommand(['stage', 'inspect', stageId], context);
  assert.equal(routed.exitCode, EXIT_CODES.success);
  assert.match(routed.stdout, /STAGE INSPECT RECORDING RESULT: state=INSPECTED/);
  assert.match(routed.stdout, /executionMode=real-local/);
});

test('REAL_STAGE download drives a real-local npm stage download --json through the adapter', () => {
  const stageId = 'stage-real-0003';
  const fake = fakeRunner(JSON.stringify({
    'left-pad': {
      id: 'left-pad@1.3.0',
      name: 'left-pad',
      version: '1.3.0',
      size: 903,
      integrity: 'sha512-abc',
      shasum: 'c8a48ff',
      filename: 'left-pad-1.3.0.tgz',
      entryCount: 2
    }
  }));
  const boundary = realReadBoundary(fake.run);
  const context = createStageDownloadRouteContext(['stage', 'download', stageId], {
    stageBoundary: boundary,
    executionMode: 'real-local'
  });

  const result = context.stageResult;
  assert.ok(result);
  assert.equal(result.state, 'DOWNLOADED');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(result.executionMode, 'real-local');
  assert.equal(result.stageId, stageId);
  assert.equal(result.download?.packageName, 'left-pad');
  assert.equal(result.download?.entryCount, 2);
  assert.deepEqual(boundary.calls, [['stage', 'download', stageId, '--json']]);

  const routed = routeCommand(['stage', 'download', stageId], context);
  assert.equal(routed.exitCode, EXIT_CODES.success);
  assert.match(routed.stdout, /STAGE DOWNLOAD RECORDING RESULT: state=DOWNLOADED/);
  assert.match(routed.stdout, /executionMode=real-local/);
  assert.match(routed.stdout, /download: packageName=left-pad/);
});

test('REAL_STAGE read degrades to FAILED when the real npm read is unparseable', () => {
  const fake = fakeRunner('not json at all', 0);
  const boundary = realReadBoundary(fake.run);
  const context = createStageListRouteContext(['stage', 'list'], {
    stageBoundary: boundary,
    executionMode: 'real-local'
  });
  assert.equal(context.stageResult?.state, 'FAILED');
  assert.equal(context.stageResult?.exitCode, EXIT_CODES.operationalFailure);
  assert.match(context.stageResult?.message ?? '', /STAGE LIST FAILED/);
});

test('without the opt-in the read path stays recording-only (executionMode=recording)', () => {
  const context = createStageListRouteContext(['stage', 'list'], { calls: [] });
  assert.equal(context.stageResult?.state, 'LISTED');
  assert.equal(context.stageResult?.executionMode, 'recording');
  assert.equal(context.stageResult?.records.length, 0);
  assert.match(context.stageResult?.note ?? '', /recording-only stand-in/);
});

test('the REAL_STAGE opt-in never exposes a write: adapter writes stay blocked', () => {
  const fake = fakeRunner('[]');
  const boundary = realReadBoundary(fake.run);
  assert.throws(
    () => boundary.approve('stage-real-0003', {
      packageName: 'left-pad',
      packageVersion: '1.3.0',
      stageId: 'stage-real-0003',
      tarballHash: `sha256:${'a'.repeat(64)}`,
      targetAccount: 'acct',
      manifestHash: 'sha256-manifest'
    }),
    /BLOCKED|allowWrites/i
  );
  assert.throws(() => boundary.reject('stage-real-0003'), /BLOCKED|allowWrites/i);
  assert.equal(fake.calls.length, 0, 'no process launched by a blocked write');
});

test('cli.ts wires REAL_STAGE=1 to the read-only adapter with allowWrites false', () => {
  const source = readFileSync(new URL('../../src/cli.ts', import.meta.url), 'utf8');
  assert.match(source, /NPM_PASSKEY_REAL_STAGE/);
  assert.match(source, /createStageCliAdapter/);
  assert.match(source, /executionMode:\s*'real-local'/);
  assert.match(source, /allowWrites:\s*false/);
});

test('help documents the REAL_STAGE opt-in for reads without claiming Registry authentication', () => {
  const list = COMMANDS.find((command) => command.name === 'stage list');
  const inspect = COMMANDS.find((command) => command.name === 'stage inspect');
  assert.ok(list);
  assert.ok(inspect);
  for (const command of [list, inspect]) {
    assert.match(command.effects, /NPM_PASSKEY_REAL_STAGE=1/);
    assert.match(command.effects, /read-only/i);
    assert.match(command.effects, /writes stay a manual gate/i);
  }
  // Writes must still describe a trapping/fail-closed boundary, not a real write.
  const approve = COMMANDS.find((command) => command.name === 'stage approve');
  const reject = COMMANDS.find((command) => command.name === 'stage reject');
  for (const command of [approve, reject]) {
    assert.ok(command);
    assert.match(command.effects, /trapping|recording/i);
    assert.doesNotMatch(command.effects, /NPM_PASSKEY_REAL_STAGE=1/);
  }
});
