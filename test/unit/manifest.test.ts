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
import { EXIT_CODES } from '../../src/exit-codes.js';
import { NPM_COMMAND_CATALOG, findManagedNpmCommand } from '../../src/npm-exec.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';

const NOW = new Date('2026-01-01T00:00:00.000Z');
const CANDIDATE_DIGEST = 'sha256:candidate-1111111111111111111111111111111111111111111111111111111111111111';

function capability(manifestHash: string): {
  manifestHash: string;
  operations: readonly string[];
  candidateArtifactDigest: string;
  expiresAt: string;
} {
  return {
    manifestHash,
    operations: ['npm-version', 'npm-publish'],
    candidateArtifactDigest: CANDIDATE_DIGEST,
    expiresAt: '2026-01-01T00:10:00.000Z'
  };
}

function fixture(overrides: Partial<Manifest> = {}): Manifest {
  return {
    manifestVersion: 1,
    batchId: 'batch-2026-01-01',
    registry: { url: 'https://registry.npmjs.org/', account: 'publisher' },
    packages: [{ path: './packages/core', identity: { name: '@scope/core', version: '1.2.3' } }],
    operations: [
      { id: 'op-1', catalogId: 'npm-version', dependsOn: [] },
      { id: 'op-2', catalogId: 'npm-publish', dependsOn: ['op-1'], status: 'planned' }
    ],
    modes: { interactive: false, publishMode: 'stage' },
    review: {
      requestedBy: 'release-engineer',
      reviewedBy: 'reviewer',
      summary: 'Stage candidate for release',
      confirmedAt: '2026-01-01T00:00:00.000Z'
    },
    ...overrides
  };
}

function manifestText(value: unknown, pretty = false): string {
  return JSON.stringify(value, null, pretty ? 2 : 0);
}

function boundary(): {
  calls: string[];
  spawn: (...args: unknown[]) => never;
  registry: { publish: (...args: unknown[]) => never; write: (...args: unknown[]) => never };
} {
  const calls: string[] = [];
  const trap = (name: string): never => {
    calls.push(name);
    throw new Error(`forbidden ${name} call`);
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

function validPlan() {
  const manifest = fixture();
  const sideEffects = boundary();
  const plan = planManifest({
    manifest,
    catalog: NPM_COMMAND_CATALOG,
    now: NOW,
    spawn: sideEffects.spawn,
    registry: sideEffects.registry
  });
  assert.equal(plan.ok, true);
  if (!plan.ok) throw new Error('valid fixture failed to plan');
  assert.deepEqual(sideEffects.calls, []);
  return plan;
}

test('valid versioned manifest is accepted with strict fields', () => {
  const result = validateManifestText(manifestText(fixture()), {
    catalog: NPM_COMMAND_CATALOG,
    now: NOW
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.manifest.manifestVersion, 1);
    assert.equal(result.manifest.registry.account, 'publisher');
  }
});

test('semantically equal manifest text with different key order and whitespace has the same hash', () => {
  const original = fixture();
  const reordered: Manifest = {
    review: {
      confirmedAt: original.review.confirmedAt,
      summary: original.review.summary,
      reviewedBy: original.review.reviewedBy,
      requestedBy: original.review.requestedBy
    },
    operations: [
      { id: 'op-1', catalogId: 'npm-version', dependsOn: [] },
      { id: 'op-2', catalogId: 'npm-publish', dependsOn: ['op-1'], status: 'planned' }
    ],
    modes: { publishMode: 'stage', interactive: false },
    packages: [{ identity: { version: '1.2.3', name: '@scope/core' }, path: './packages/core' }],
    registry: { account: 'publisher', url: 'https://registry.npmjs.org/' },
    batchId: 'batch-2026-01-01',
    manifestVersion: 1
  };
  const independentlyBuilt = {
    batchId: 'batch-2026-01-01',
    manifestVersion: 1,
    modes: { publishMode: 'stage', interactive: false },
    operations: [
      { catalogId: 'npm-version', id: 'op-1', dependsOn: [] },
      { catalogId: 'npm-publish', status: 'planned', dependsOn: ['op-1'], id: 'op-2' }
    ],
    packages: [{ identity: { version: '1.2.3', name: '@scope/core' }, path: './packages/core' }],
    registry: { account: 'publisher', url: 'https://registry.npmjs.org/' },
    review: {
      confirmedAt: '2026-01-01T00:00:00.000Z',
      summary: 'Stage candidate for release',
      reviewedBy: 'reviewer',
      requestedBy: 'release-engineer'
    }
  } as Manifest;
  const left = canonicalManifestHash(original);
  const right = canonicalManifestHash(reordered);
  const third = canonicalManifestHash(independentlyBuilt);
  assert.match(left, /^sha256:[a-f0-9]{64}$/);
  assert.equal(left, right);
  assert.equal(left, third);
});

test('operation, package, review, and mode changes each alter the canonical hash', () => {
  const base = canonicalManifestHash(fixture());
  const changedOperation = canonicalManifestHash(fixture({
    operations: [
      { id: 'op-1', catalogId: 'npm-version', dependsOn: [] },
      { id: 'op-2', catalogId: 'npm-access', dependsOn: ['op-1'], status: 'planned' }
    ]
  }));
  const changedMode = canonicalManifestHash(fixture({ modes: { interactive: false, publishMode: 'direct' } }));
  const changedPath = canonicalManifestHash(fixture({
    packages: [{ path: './packages/other', identity: { name: '@scope/core', version: '1.2.3' } }]
  }));
  const changedVersion = canonicalManifestHash(fixture({
    packages: [{ path: './packages/core', identity: { name: '@scope/core', version: '1.2.4' } }]
  }));
  const changedSummary = canonicalManifestHash(fixture({
    review: {
      requestedBy: 'release-engineer',
      reviewedBy: 'reviewer',
      summary: 'Direct publish candidate',
      confirmedAt: '2026-01-01T00:00:00.000Z'
    }
  }));
  assert.notEqual(base, changedOperation);
  assert.notEqual(base, changedMode);
  assert.notEqual(base, changedPath);
  assert.notEqual(base, changedVersion);
  assert.notEqual(base, changedSummary);
});

test('dependency cycles are rejected with the involved operation ids', () => {
  const cyclic = fixture({
    operations: [
      { id: 'op-1', catalogId: 'npm-version', dependsOn: ['op-2'] },
      { id: 'op-2', catalogId: 'npm-version', dependsOn: ['op-1'] }
    ]
  });
  const result = planManifest({ manifest: cyclic, catalog: NPM_COMMAND_CATALOG, now: NOW });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, EXIT_CODES.usageError);
    assert.match(result.error, /operations\[0\]\.dependsOn/);
    assert.match(result.error, /op-1/);
    assert.match(result.error, /op-2/);
  }
});

test('duplicate catalog ids are rejected before validation or authorization can disagree', () => {
  const safe = NPM_COMMAND_CATALOG.find((entry) => entry.id === 'npm-version');
  const destructive = NPM_COMMAND_CATALOG.find((entry) => entry.id === 'npm-publish');
  assert.ok(safe && destructive);
  const catalog = [
    safe,
    { ...safe, upstreamSourceRef: `${safe.upstreamSourceRef} duplicate` },
    destructive
  ];
  const manifest = fixture({ operations: [{ id: 'op-1', catalogId: 'npm-version' }] });
  const validation = validateManifestText(JSON.stringify(manifest), { catalog, now: NOW });
  assert.equal(validation.ok, false);
  if (!validation.ok) assert.match(validation.error, /catalog/);

  const plan = planManifest({ manifest, catalog, now: NOW });
  assert.equal(plan.ok, false);
  if (!plan.ok) assert.equal(plan.exitCode, EXIT_CODES.usageError);
});

test('destructive confirmation tracks catalog risk classes exactly', () => {
  const destructiveIds = NPM_COMMAND_CATALOG
    .filter((entry) => entry.riskClass === 'destructive')
    .map((entry) => entry.id);
  const plan = planManifest({
    manifest: fixture({
      operations: destructiveIds.map((catalogId, index) => ({
        id: `op-${index + 1}`,
        catalogId,
        status: 'planned'
      }))
    }),
    catalog: NPM_COMMAND_CATALOG,
    now: NOW
  });
  assert.equal(plan.ok, true);
  if (plan.ok) {
    assert.deepEqual(
      plan.operations.filter((operation) => operation.requiresSeparateConfirmation).map((operation) => operation.catalogId),
      destructiveIds
    );
  }
});

test('planner rejects malformed JSON, unknown version, unexpected fields, invalid paths, and unknown operations', () => {
  const cases: Array<[string, string, RegExp]> = [
    ['malformed JSON', '{not json', /field=manifest/],
    ['unknown version', manifestText(fixture({ manifestVersion: 2 })), /field=manifestVersion/],
    ['unexpected field', manifestText({ ...fixture(), surprise: true }), /field=surprise/],
    ['invalid path', manifestText(fixture({ packages: [{ path: '../../etc', identity: { name: 'pkg', version: '1.0.0' } }] })), /field=packages\[0\]\.path/],
    ['unknown operation', manifestText(fixture({ operations: [{ id: 'op-1', catalogId: 'not-in-catalog' }] })), /field=operations\[0\]\.catalogId/]
  ];
  for (const [label, value, pattern] of cases) {
    const result = validateManifestText(value, { catalog: NPM_COMMAND_CATALOG, now: NOW });
    assert.equal(result.ok, false, label);
    if (!result.ok) {
      assert.equal(result.exitCode, EXIT_CODES.usageError, label);
      assert.match(result.error, pattern, label);
    }
  }
});

test('secret-bearing manifest is a redacted policy block', () => {
  const manifest = fixture();
  manifest.review = { ...manifest.review, note: TEST_SENTINELS.openai };
  const result = validateManifestText(manifestText(manifest), {
    catalog: NPM_COMMAND_CATALOG,
    now: NOW
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, EXIT_CODES.policyBlock);
    assert.match(result.error, /\[REDACTED\]/);
    assert.ok(!result.error.includes(TEST_SENTINELS.openai));
  }
});

test('plan is read-only and classifies risks with per-action destructive confirmations', () => {
  const plan = validPlan();
  assert.equal(plan.readOnly, true);
  assert.equal(plan.manifestHash, canonicalManifestHash(fixture()));
  assert.deepEqual(plan.operations.map((operation) => operation.catalogId), ['npm-version', 'npm-publish']);
  assert.deepEqual(plan.operations.map((operation) => operation.riskClass), ['read-only', 'destructive']);
  assert.deepEqual(plan.operations.map((operation) => operation.resolvedOrder), [0, 1]);
  assert.equal(plan.operations[0]?.requiresSeparateConfirmation, false);
  assert.equal(plan.operations[1]?.requiresSeparateConfirmation, true);
  assert.match(plan.report, /READ-ONLY DRY RUN/);
  assert.match(plan.report, /candidate artifact digest field/);
  assert.match(plan.report, /T-12\/T-13/);
});

test('unsupported catalog operations are planned explicitly but cannot authorize writes', () => {
  const result = planManifest({
    manifest: fixture({ operations: [{ id: 'op-1', catalogId: 'npm-publish', status: 'planned' }] }),
    catalog: NPM_COMMAND_CATALOG,
    now: NOW
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.operations[0]?.supportStatus, 'unsupported');
    assert.equal(result.operations[0]?.plannedOnly, true);
    assert.equal(result.operations[0]?.authorizable, false);
  }
});

test('write gate accepts an exact bound capability without touching side-effect boundaries', () => {
  const plan = validPlan();
  const sideEffects = boundary();
  const result = authorizeWrite({
    manifestHash: plan.manifestHash,
    operation: 'npm-version',
    candidateArtifactDigest: CANDIDATE_DIGEST,
    capability: capability(plan.manifestHash),
    now: NOW,
    spawn: sideEffects.spawn,
    registry: sideEffects.registry
  });
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(sideEffects.calls, []);
});

test('missing, expired, manifest-mismatched, operation-mismatched, and digest-mismatched capabilities make zero calls', () => {
  const plan = validPlan();
  const baseCapability = capability(plan.manifestHash);
  const variants: Array<[string, unknown]> = [
    ['missing', undefined],
    ['expired', { ...baseCapability, expiresAt: '2025-12-31T23:59:59.999Z' }],
    ['manifest mismatch', { ...baseCapability, manifestHash: 'sha256:other' }],
    ['operation mismatch', { ...baseCapability, operations: ['npm-view-version'] }],
    ['digest mismatch', { ...baseCapability, candidateArtifactDigest: 'sha256:other' }]
  ];
  for (const [label, variant] of variants) {
    const sideEffects = boundary();
    const result = authorizeWrite({
      manifestHash: plan.manifestHash,
      operation: 'npm-version',
      candidateArtifactDigest: CANDIDATE_DIGEST,
      capability: variant,
      now: NOW,
      spawn: sideEffects.spawn,
      registry: sideEffects.registry
    });
    assert.equal(result.ok, false, label);
    if (!result.ok) {
      assert.equal(result.exitCode, EXIT_CODES.policyBlock, label);
      assert.match(result.error, /APPROVAL BLOCKED/, label);
    }
    assert.deepEqual(sideEffects.calls, [], label);
  }
});

test('destructive operation needs a separate confirmation in addition to capability binding', () => {
  const plan = validPlan();
  const sideEffects = boundary();
  const base = {
    manifestHash: plan.manifestHash,
    operation: 'npm-publish',
    candidateArtifactDigest: CANDIDATE_DIGEST,
    capability: capability(plan.manifestHash),
    now: NOW,
    spawn: sideEffects.spawn,
    registry: sideEffects.registry
  };
  const missing = authorizeWrite(base);
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.exitCode, EXIT_CODES.userActionRequired);

  const accepted = authorizeWrite({ ...base, destructiveActionConfirmed: true });
  assert.deepEqual(accepted, { ok: true });
  assert.deepEqual(sideEffects.calls, []);
});

test('sentinels never appear in manifest validation results or write-gate errors', () => {
  const sideEffects = boundary();
  const secretManifest = fixture();
  secretManifest.review = { ...secretManifest.review, note: TEST_SENTINELS.github };
  const badManifest = validateManifestText(manifestText(secretManifest), {
    catalog: NPM_COMMAND_CATALOG,
    now: NOW
  });
  const blockedGate = authorizeWrite({
    manifestHash: TEST_SENTINELS.jwt,
    operation: 'npm-version',
    candidateArtifactDigest: TEST_SENTINELS.aws,
    capability: {
      manifestHash: TEST_SENTINELS.jwt,
      operations: ['npm-version'],
      candidateArtifactDigest: TEST_SENTINELS.aws,
      expiresAt: '2099-01-01T00:00:00.000Z'
    },
    now: NOW,
    spawn: sideEffects.spawn,
    registry: sideEffects.registry
  });
  const serialized = JSON.stringify({ badManifest, blockedGate, calls: sideEffects.calls });
  for (const sentinel of Object.values(TEST_SENTINELS)) {
    assert.ok(!serialized.includes(sentinel), `sentinel leaked: ${sentinel}`);
  }
  assert.deepEqual(sideEffects.calls, []);
});

test('stage approve stays globally unsupported, so the ordinary exec route can never run it', () => {
  assert.equal(findManagedNpmCommand(['stage', 'approve', 'stage-1']), undefined);
  assert.equal(findManagedNpmCommand(['publish']), undefined);
  const entry = NPM_COMMAND_CATALOG.find((item) => item.id === 'npm-stage-approve');
  assert.ok(entry !== undefined);
  assert.equal(entry.status, 'unsupported', 'global status must stay unsupported');
  assert.equal(entry.batchWriteMode, 'human-gated', 'batch capability is a separate flag');
  assert.equal(entry.riskClass, 'state-changing');
  assert.equal(entry.batchable, false, 'the ordinary catalog executor must not batch it');
});

test('the batch planner treats the human-gated shape as executable and authorizable', () => {
  const manifest = fixture({
    operations: [{ id: 'op-approve', catalogId: 'npm-stage-approve', package: '@scope/core', dependsOn: [] }]
  });
  const sideEffects = boundary();
  const plan = planManifest({
    manifest,
    catalog: NPM_COMMAND_CATALOG,
    now: NOW,
    spawn: sideEffects.spawn,
    registry: sideEffects.registry
  });
  assert.equal(plan.ok, true);
  if (!plan.ok) throw new Error('expected a successful plan');
  const operation = plan.operations.find((item) => item.catalogId === 'npm-stage-approve');
  assert.ok(operation !== undefined);
  assert.equal(operation.supportStatus, 'unsupported');
  assert.equal(operation.executable, true);
  assert.equal(operation.authorizable, true);
  assert.equal(operation.riskClass, 'state-changing');
  assert.deepEqual(sideEffects.calls, []);
});
