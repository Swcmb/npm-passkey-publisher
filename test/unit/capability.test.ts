// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { validateCapability } from '../../src/capability.js';
import { EXIT_CODES } from '../../src/exit-codes.js';

const CAPABILITY = {
  manifestHash: 'sha256:manifest-1',
  operations: ['publish:stage'],
  candidateArtifactDigest: 'sha256:artifact-1',
  expiresAt: '2099-01-01T00:00:00.000Z'
};

function assertRejected(capability: unknown, field: string): void {
  const result = validateCapability(capability, {
    manifestHash: 'sha256:manifest-1',
    operation: 'publish:stage',
    candidateArtifactDigest: 'sha256:artifact-1',
    now: new Date('2026-01-01T00:00:00.000Z')
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, EXIT_CODES.policyBlock);
    assert.match(result.error, new RegExp(`field=${field}\\b`));
  }
}

test('valid unexpired capability bound to the requested operation is accepted', () => {
  const result = validateCapability(CAPABILITY, {
    manifestHash: 'sha256:manifest-1',
    operation: 'publish:stage',
    candidateArtifactDigest: 'sha256:artifact-1',
    now: new Date('2026-01-01T00:00:00.000Z')
  });
  assert.deepEqual(result, { ok: true });
});

test('missing capability is a policy block', () => {
  assertRejected(undefined, 'capability');
});

test('expired capability is a policy block', () => {
  assertRejected({
    ...CAPABILITY,
    expiresAt: '2025-12-31T23:59:59.999Z'
  }, 'expiresAt');
});

test('manifest hash mismatch is a policy block', () => {
  assertRejected({ ...CAPABILITY, manifestHash: 'sha256:other-manifest' }, 'manifestHash');
});

test('operation mismatch is a policy block', () => {
  assertRejected({ ...CAPABILITY, operations: ['publish:direct'] }, 'operations');
});

test('candidate artifact digest mismatch is a policy block', () => {
  assertRejected({ ...CAPABILITY, candidateArtifactDigest: 'sha256:other-artifact' }, 'candidateArtifactDigest');
});

test('secret-bearing capability data is rejected with redaction', () => {
  const sentinel = 'xoxb-123456789012-1234567890123-abcdefghijklmnopqrstuvwxyz';
  const result = validateCapability({
    ...CAPABILITY,
    manifestHash: sentinel
  }, {
    manifestHash: 'sha256:manifest-1',
    operation: 'publish:stage',
    candidateArtifactDigest: 'sha256:artifact-1',
    now: new Date('2026-01-01T00:00:00.000Z')
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, EXIT_CODES.policyBlock);
    assert.ok(!result.error.includes(sentinel));
    assert.match(result.error, /\[REDACTED\]/);
  }
});

test('identical sentinel binding fields are rejected even when request and capability match', () => {
  const sentinel = 'ghp_abcdefghijklmnopqrstuvwxyz';
  const result = validateCapability({
    manifestHash: sentinel,
    operations: ['publish:stage'],
    candidateArtifactDigest: sentinel,
    expiresAt: '2099-01-01T00:00:00.000Z'
  }, {
    manifestHash: sentinel,
    operation: 'publish:stage',
    candidateArtifactDigest: sentinel,
    now: new Date('2026-01-01T00:00:00.000Z')
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, EXIT_CODES.policyBlock);
    assert.ok(!result.error.includes(sentinel));
    assert.match(result.error, /\[REDACTED\]/);
  }
});
