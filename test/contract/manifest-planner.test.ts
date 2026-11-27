// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  authorizeWrite,
  canonicalManifestHash,
  planManifest,
  validateManifestText,
  type Manifest
} from '../../src/manifest.js';
import { NPM_COMMAND_CATALOG } from '../../src/npm-exec.js';

const NOW = new Date('2026-01-01T00:00:00.000Z');

function manifest(operations: Manifest['operations'] = [
  { id: 'op-1', catalogId: 'npm-version', package: '@scope/core', dependsOn: [] },
  { id: 'op-2', catalogId: 'npm-publish', package: '@scope/core', dependsOn: ['op-1'], status: 'planned' }
]): Manifest {
  return {
    manifestVersion: 1,
    batchId: 'batch-contract',
    registry: { url: 'https://registry.npmjs.org/', account: 'publisher' },
    packages: [{ path: './packages/core', identity: { name: '@scope/core', version: '1.2.3' } }],
    operations,
    modes: { interactive: false, publishMode: 'stage' },
    review: {
      requestedBy: 'release-engineer',
      reviewedBy: 'reviewer',
      summary: 'Stage candidate for release',
      confirmedAt: '2026-01-01T00:00:00.000Z'
    }
  };
}

function activeBoundary(): { calls: string[]; spawn: (...args: unknown[]) => never; registry: { publish: (...args: unknown[]) => never; write: (...args: unknown[]) => never } } {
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

test('contract: manifest planning is read-only and formatting-independent', () => {
  const boundary = activeBoundary();
  const compact = JSON.stringify(manifest());
  const pretty = JSON.stringify(manifest(), null, 2);
  const compactResult = validateManifestText(compact, { catalog: NPM_COMMAND_CATALOG, now: NOW });
  const prettyResult = validateManifestText(pretty, { catalog: NPM_COMMAND_CATALOG, now: NOW });
  assert.equal(compactResult.ok, true);
  assert.equal(prettyResult.ok, true);
  if (!compactResult.ok || !prettyResult.ok) return;

  assert.equal(canonicalManifestHash(compactResult.manifest), canonicalManifestHash(prettyResult.manifest));
  const plan = planManifest({
    manifest: compactResult.manifest,
    catalog: NPM_COMMAND_CATALOG,
    now: NOW,
    spawn: boundary.spawn,
    registry: boundary.registry
  });
  assert.equal(plan.ok, true);
  if (plan.ok) {
    assert.equal(plan.readOnly, true);
    assert.match(plan.report, /READ-ONLY DRY RUN/);
    assert.match(plan.report, /candidate artifact digest field/);
    assert.equal(plan.operations[1]?.requiresSeparateConfirmation, true);
  }
  assert.deepEqual(boundary.calls, []);
});

test('contract: unsupported catalog operations require an explicit planned marker', () => {
  const unmarked = validateManifestText(JSON.stringify(manifest([
    { id: 'op-1', catalogId: 'npm-publish', package: '@scope/core', dependsOn: [], status: undefined }
  ])), { catalog: NPM_COMMAND_CATALOG, now: NOW });
  assert.equal(unmarked.ok, false);
  if (!unmarked.ok) assert.match(unmarked.error, /field=operations\[0\]\.status/);

  const marked = planManifest({
    manifest: manifest([
      { id: 'op-1', catalogId: 'npm-publish', package: '@scope/core', dependsOn: [], status: 'planned' }
    ]),
    catalog: NPM_COMMAND_CATALOG,
    now: NOW
  });
  assert.equal(marked.ok, true);
  if (marked.ok) {
    assert.equal(marked.operations[0]?.supportStatus, 'unsupported');
    assert.equal(marked.operations[0]?.plannedOnly, true);
    assert.equal(marked.operations[0]?.executable, false);
    assert.equal(marked.operations[0]?.riskClass, 'destructive');
  }
});

test('contract: write gate reuses capability binding and zero-call boundaries', () => {
  const boundary = activeBoundary();
  const plan = planManifest({ manifest: manifest(), catalog: NPM_COMMAND_CATALOG, now: NOW });
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  const candidateArtifactDigest = 'sha256:candidate-contract';
  const capability = {
    manifestHash: plan.manifestHash,
    operations: ['npm-version'],
    candidateArtifactDigest,
    expiresAt: '2026-01-01T00:10:00.000Z'
  };
  const accepted = authorizeWrite({
    manifestHash: plan.manifestHash,
    operation: 'npm-version',
    candidateArtifactDigest,
    capability,
    plan,
    now: NOW,
    spawn: boundary.spawn,
    registry: boundary.registry
  });
  assert.deepEqual(accepted, { ok: true });

  const rejected = authorizeWrite({
    manifestHash: plan.manifestHash,
    operation: 'npm-view-version',
    candidateArtifactDigest,
    capability,
    plan,
    now: NOW,
    spawn: boundary.spawn,
    registry: boundary.registry
  });
  assert.equal(rejected.ok, false);

  const destructiveAccepted = authorizeWrite({
    manifestHash: plan.manifestHash,
    operation: 'npm-publish',
    candidateArtifactDigest,
    capability: {
      manifestHash: plan.manifestHash,
      operations: ['npm-publish'],
      candidateArtifactDigest,
      expiresAt: '2026-01-01T00:10:00.000Z'
    },
    catalog: NPM_COMMAND_CATALOG,
    destructiveActionConfirmed: true,
    now: NOW,
    spawn: boundary.spawn,
    registry: boundary.registry
  });
  assert.deepEqual(destructiveAccepted, { ok: true });
  assert.deepEqual(boundary.calls, []);
});
