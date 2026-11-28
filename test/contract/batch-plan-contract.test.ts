// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  createBatchPlanRouteContext,
  type BatchPlanRouteContext
} from '../../src/batch-plan-edge.js';
import { COMMANDS, NO_SIDE_EFFECTS, renderHelp, routeCommand, type RouteResult } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import {
  canonicalManifestHash,
  planManifest,
  validateManifestText,
  type Manifest,
  type PlanManifestRequest
} from '../../src/manifest.js';
import { NPM_COMMAND_CATALOG } from '../../src/npm-exec.js';

const ARGS = ['batch', 'plan', 'manifest.json'];
const MANIFEST_PATH = fileURLToPath(new URL('../fixtures/batch-plan/manifest.json', import.meta.url));
const fixtureText = readFileSync(MANIFEST_PATH, 'utf8');
const fixtureManifest = JSON.parse(fixtureText) as Manifest;

interface RecordingBoundary {
  calls: string[];
  spawn: (...args: unknown[]) => never;
  registry: { publish: (...args: unknown[]) => never; write: (...args: unknown[]) => never };
}

function recordingBoundary(): RecordingBoundary {
  const calls: string[] = [];
  const record = (name: string): never => {
    calls.push(name);
    throw new Error(`${name} reached a write boundary`);
  };
  return {
    calls,
    spawn: (...args: unknown[]) => record(args.length > -1 ? 'spawn' : ''),
    registry: {
      publish: (...args: unknown[]) => record(args.length > -1 ? 'registry.publish' : ''),
      write: (...args: unknown[]) => record(args.length > -1 ? 'registry.write' : '')
    }
  };
}

function routeWithText(text: string): { context: BatchPlanRouteContext; result: RouteResult } {
  const context = createBatchPlanRouteContext(ARGS, { readFile: () => text });
  return { context, result: routeCommand(ARGS, context) };
}

test('contract: batch plan route reports a read-only dry run with zero write calls', () => {
  const boundary = recordingBoundary();
  const validation = validateManifestText(JSON.stringify(fixtureManifest), {
    catalog: NPM_COMMAND_CATALOG,
    spawn: boundary.spawn,
    registry: boundary.registry
  });
  assert.equal(validation.ok, true);
  if (!validation.ok) return;

  const batchPlanInputs: PlanManifestRequest = {
    manifest: validation.manifest,
    spawn: boundary.spawn,
    registry: boundary.registry
  };
  const plan = planManifest(batchPlanInputs);
  assert.equal(plan.ok, true);
  if (plan.ok) assert.equal(plan.readOnly, true);

  const result = routeCommand(ARGS, { ...NO_SIDE_EFFECTS, batchPlanInputs });
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /READ-ONLY DRY RUN: no npm pack, spawn, registry call, or write was performed\./);
  assert.match(result.stdout, /manifestHash=sha256:[0-9a-f]{64}/);
  assert.match(result.stdout, /^0: npm-version risk=read-only status=supported$/m);
  assert.match(result.stdout, /^1: npm-publish risk=destructive status=unsupported separate per-action confirmation required$/m);
  assert.ok(!result.stdout.includes('catalogEntryId'));
  assert.deepEqual(boundary.calls, []);
});

test('contract: canonical hash is identical for compact, pretty, and reordered manifests', () => {
  const boundary = recordingBoundary();
  const reordered = {
    review: fixtureManifest.review,
    modes: fixtureManifest.modes,
    operations: fixtureManifest.operations,
    packages: fixtureManifest.packages,
    registry: fixtureManifest.registry,
    batchId: fixtureManifest.batchId,
    manifestVersion: fixtureManifest.manifestVersion
  };
  const sources = [
    JSON.stringify(fixtureManifest),
    JSON.stringify(fixtureManifest, null, 2),
    JSON.stringify(reordered, null, 4)
  ];
  const hashes: string[] = [];
  for (const source of sources) {
    const validation = validateManifestText(source, {
      catalog: NPM_COMMAND_CATALOG,
      spawn: boundary.spawn,
      registry: boundary.registry
    });
    assert.equal(validation.ok, true);
    if (!validation.ok) return;
    hashes.push(canonicalManifestHash(validation.manifest));
  }
  assert.equal(hashes[0], hashes[1]);
  assert.equal(hashes[0], hashes[2]);
  assert.match(hashes[0] ?? '', /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(boundary.calls, []);
});

test('contract: a changed batch id or package version invalidates the manifest hash', () => {
  const baseline = validateManifestText(fixtureText, { catalog: NPM_COMMAND_CATALOG });
  const changedBatch = validateManifestText(
    JSON.stringify({ ...fixtureManifest, batchId: 'batch-plan-fixture-changed' }),
    { catalog: NPM_COMMAND_CATALOG }
  );
  const firstPackage = fixtureManifest.packages[0];
  assert.ok(firstPackage);
  const changedVersion = validateManifestText(
    JSON.stringify({
      ...fixtureManifest,
      packages: [{ ...firstPackage, identity: { ...firstPackage.identity, version: '1.0.1' } }]
    }),
    { catalog: NPM_COMMAND_CATALOG }
  );
  assert.equal(baseline.ok, true);
  assert.equal(changedBatch.ok, true);
  assert.equal(changedVersion.ok, true);
  if (!baseline.ok || !changedBatch.ok || !changedVersion.ok) return;

  const baselineHash = canonicalManifestHash(baseline.manifest);
  assert.notEqual(baselineHash, canonicalManifestHash(changedBatch.manifest));
  assert.notEqual(baselineHash, canonicalManifestHash(changedVersion.manifest));

  const baseRoute = routeWithText(fixtureText);
  const changedRoute = routeWithText(JSON.stringify({ ...fixtureManifest, batchId: 'batch-plan-fixture-changed' }));
  assert.equal(baseRoute.result.exitCode, EXIT_CODES.success);
  assert.equal(changedRoute.result.exitCode, EXIT_CODES.success);
  assert.ok(!baseRoute.result.stdout.includes(canonicalManifestHash(changedBatch.manifest)));
  assert.ok(changedRoute.result.stdout.includes(canonicalManifestHash(changedBatch.manifest)));
  assert.deepEqual(baseRoute.context.calls, []);
  assert.deepEqual(changedRoute.context.calls, []);
});

test('contract: invalid JSON is a usage error before any write boundary', () => {
  const { context, result } = routeWithText('{ not json');
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /MANIFEST INVALID/);
  assert.match(result.stderr, /Use --help for command shapes/);
  assert.deepEqual(context.calls, []);
});

test('contract: an unsupported catalog operation without planned status is rejected', () => {
  const unmarked = {
    ...fixtureManifest,
    operations: fixtureManifest.operations.map((operation, index) => (
      index === 1 ? { ...operation, status: undefined } : operation
    ))
  };
  const { context, result } = routeWithText(JSON.stringify(unmarked));
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /field=operations\[1\]\.status/);
  assert.deepEqual(context.calls, []);
});

test('contract: a dependency cycle is rejected before any write boundary', () => {
  const cyclic = {
    ...fixtureManifest,
    operations: fixtureManifest.operations.map((operation, index) => (
      index === 0 ? { ...operation, dependsOn: ['op-publish'] } : operation
    ))
  };
  const { context, result } = routeWithText(JSON.stringify(cyclic));
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /dependency cycle/);
  assert.deepEqual(context.calls, []);
});

test('contract: help documents batch plan as an available read-only command', () => {
  assert.match(renderHelp(), /^- batch plan <manifest> \[available\]$/m);
  const command = COMMANDS.find((candidate) => candidate.name === 'batch plan <manifest>');
  assert.ok(command);
  assert.equal(command.status, 'available');
  assert.deepEqual(command.pattern, ['batch', 'plan', '<manifest>']);
});
