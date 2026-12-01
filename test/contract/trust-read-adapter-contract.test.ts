// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { createReadOnlyTrustBoundary } from '../../src/trust-read-adapter.js';
import { createTrustListRouteContext, createTrustRevokeRouteContext } from '../../src/trust-edge.js';

/**
 * The read-only adapter plugs into the existing trust edge via an injected
 * boundary. Conflict detection and FR-19 revoke blocking are re-used from the
 * pure trust workflow; this contract proves those decisions consume the
 * adapter's real discovery without opening any write path.
 */
const ENTRY_A = Object.freeze({
  packageName: 'pkg',
  repository: 'owner/one',
  workflow: 'publish.yml',
  entryId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
});
const ENTRY_B = Object.freeze({
  packageName: 'pkg',
  repository: 'owner/two',
  workflow: 'release.yml',
  entryId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
});

function boundary(entries: readonly object[]) {
  return createReadOnlyTrustBoundary({
    enabled: true,
    runner: () => ({ exitCode: 0, stdout: JSON.stringify(entries) }),
    parseListResponse: () => entries as never,
    identity: { repository: 'owner/one', workflow: 'publish.yml' }
  });
}

test('injected read-only discovery produces LISTED with no mutation', () => {
  const ctx = createTrustListRouteContext(['trust', 'list'], {
    request: { packageName: 'pkg', boundaries: { trust: boundary([ENTRY_A]) } }
  });
  assert.ok(ctx.trustResult !== undefined);
  assert.match(ctx.trustResult.message, /TRUST LIST COMPLETE/);
  assert.equal(ctx.trustResult.writeAttempts, 0);
  assert.equal(ctx.trustResult.realWrite, 'NONE');
  assert.equal(ctx.trustResult.manualGate, 'PENDING');
});

test('two discovered entries drive CONFLICT_STOP and block mutation', () => {
  const ctx = createTrustListRouteContext(['trust', 'list'], {
    request: { packageName: 'pkg', boundaries: { trust: boundary([ENTRY_A, ENTRY_B]) } }
  });
  assert.ok(ctx.trustResult !== undefined);
  assert.match(ctx.trustResult.message, /multiple Trust entries/);
  assert.equal(ctx.trustResult.mutationBlocked, true);
  assert.equal(ctx.trustResult.realWrite, 'NONE');
});

test('FR-19: revoke stays BLOCKED/PENDING even with a discovered entry', () => {
  const ctx = createTrustRevokeRouteContext(['trust', 'revoke', 'pkg'], {
    request: {
      confirmations: { revokeDestructive: true },
      boundaries: { trust: boundary([ENTRY_A]) }
    }
  });
  assert.ok(ctx.trustResult !== undefined);
  assert.match(ctx.trustResult.message, /BLOCKED|NOT|manual|PENDING/i);
  assert.equal(ctx.trustResult.realWrite, 'NONE');
});
