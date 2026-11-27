// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { authorizeWrite, planManifest, validateManifestText } from '../../src/manifest.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { NPM_COMMAND_CATALOG } from '../../src/npm-exec.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';

const NOW = new Date('2026-01-01T00:00:00.000Z');

function manifestWithSecret(secret: string): string {
  return JSON.stringify({
    manifestVersion: 1,
    batchId: 'batch-security',
    registry: { url: 'https://registry.npmjs.org/', account: 'publisher' },
    packages: [{ path: './packages/core', identity: { name: '@scope/core', version: '1.2.3' } }],
    operations: [{ id: 'op-1', catalogId: 'npm-version', package: '@scope/core', dependsOn: [] }],
    modes: { interactive: false, publishMode: 'stage' },
    review: {
      requestedBy: 'release-engineer',
      reviewedBy: 'reviewer',
      summary: secret,
      confirmedAt: '2026-01-01T00:00:00.000Z'
    }
  });
}

function trappingBoundary(): { calls: string[]; spawn: (...args: unknown[]) => never; registry: { publish: (...args: unknown[]) => never; write: (...args: unknown[]) => never } } {
  const calls: string[] = [];
  const trap = (name: string): never => {
    calls.push(name);
    throw new Error(`${name} was called`);
  };
  return {
    calls,
    spawn: (...args: unknown[]) => trap(args.length > -1 ? 'spawn' : ''),
    registry: {
      publish: (...args: unknown[]) => trap(args.length > -1 ? 'registry.publish' : ''),
      write: (...args: unknown[]) => trap(args.length > -1 ? 'registry.write' : '')
    }
  };
}

test('security: manifest validation rejects every secret sentinel as a redacted policy block', () => {
  for (const sentinel of Object.values(TEST_SENTINELS)) {
    const result = validateManifestText(manifestWithSecret(sentinel), {
      catalog: NPM_COMMAND_CATALOG,
      now: NOW
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.exitCode, EXIT_CODES.policyBlock);
      assert.ok(!result.error.includes(sentinel));
      assert.match(result.error, /\[REDACTED\]/);
    }
  }
});

test('security: planning and every write-gate rejection make zero side-effect calls', () => {
  const boundary = trappingBoundary();
  const valid = validateManifestText(manifestWithSecret('safe summary').replace(/"summary":"safe summary"/, '"summary":"stage release"'), {
    catalog: NPM_COMMAND_CATALOG,
    now: NOW
  });
  assert.equal(valid.ok, true);
  if (!valid.ok) return;

  const plan = planManifest({
    manifest: valid.manifest,
    catalog: NPM_COMMAND_CATALOG,
    now: NOW,
    spawn: boundary.spawn,
    registry: boundary.registry
  });
  assert.equal(plan.ok, true);
  if (!plan.ok) return;

  const capability = {
    manifestHash: plan.manifestHash,
    operations: ['npm-version'],
    candidateArtifactDigest: 'sha256:candidate-security',
    expiresAt: '2026-01-01T00:10:00.000Z'
  };
  const variants: unknown[] = [
    undefined,
    { ...capability, expiresAt: '2025-01-01T00:00:00.000Z' },
    { ...capability, manifestHash: 'sha256:other' },
    { ...capability, operations: ['npm-publish'] },
    { ...capability, candidateArtifactDigest: 'sha256:other' }
  ];
  for (const variant of variants) {
    const result = authorizeWrite({
      manifestHash: plan.manifestHash,
      operation: 'npm-version',
      candidateArtifactDigest: 'sha256:candidate-security',
      capability: variant,
      plan,
      now: NOW,
      spawn: boundary.spawn,
      registry: boundary.registry
    });
    assert.equal(result.ok, false);
  }
  assert.deepEqual(boundary.calls, []);
});

test('security: capability secret sentinels are rejected without reaching boundaries or reports', () => {
  const boundary = trappingBoundary();
  const result = authorizeWrite({
    manifestHash: TEST_SENTINELS.github,
    operation: 'npm-version',
    candidateArtifactDigest: TEST_SENTINELS.aws,
    capability: {
      manifestHash: TEST_SENTINELS.github,
      operations: ['npm-version'],
      candidateArtifactDigest: TEST_SENTINELS.aws,
      expiresAt: '2099-01-01T00:00:00.000Z'
    },
    now: NOW,
    spawn: boundary.spawn,
    registry: boundary.registry
  });
  assert.equal(result.ok, false);
  const serialized = JSON.stringify({ result, calls: boundary.calls });
  for (const sentinel of Object.values(TEST_SENTINELS)) {
    assert.ok(!serialized.includes(sentinel));
  }
  assert.deepEqual(boundary.calls, []);
});
