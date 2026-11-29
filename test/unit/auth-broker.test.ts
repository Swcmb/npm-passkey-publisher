// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { computeTotp, decodeBase32 } from '../../src/auth-broker.js';

// RFC 6238 Appendix B — SHA-1, 8-digit outputs, seed "12345678901234567890" in base32.
const RFC_SEED = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const VECTORS = [
  [59, '94287082'],
  [1111111109, '07081804'],
  [1111111111, '14050471'],
  [1234567890, '89005924'],
  [2000000000, '69279037'],
  [20000000000, '65353130']
] as const;

test('RFC 6238 Appendix B SHA-1 vectors pass with digits=8', () => {
  for (const [seconds, expected] of VECTORS) {
    assert.equal(computeTotp(RFC_SEED, seconds * 1000, { digits: 8 }), expected, `T=${seconds}`);
  }
});

test('default output is a 6-digit zero-padded code', () => {
  const code = computeTotp(RFC_SEED, 59 * 1000);
  assert.match(code, /^\d{6}$/);
  assert.equal(code, '287082');
});

test('decodeBase32 is case-insensitive and ignores padding/space', () => {
  const canonical = decodeBase32(RFC_SEED);
  assert.deepEqual(decodeBase32(RFC_SEED.toLowerCase()), canonical);
  assert.deepEqual(decodeBase32(` ${RFC_SEED} `), canonical);
  assert.deepEqual(decodeBase32(`${RFC_SEED}====`), canonical);
});

test('decodeBase32 rejects invalid characters', () => {
  assert.throws(() => decodeBase32('NOT-BASE32-!'));
  assert.throws(() => decodeBase32('GEZDGNBVGY3TQOJQ1'));
});

test('TOTP code changes at a 30-second step boundary', () => {
  assert.notEqual(computeTotp(RFC_SEED, 29_000), computeTotp(RFC_SEED, 30_000));
});

test('sha256 and sha512 options produce 6-digit codes', () => {
  assert.match(computeTotp(RFC_SEED, 59_000, { algorithm: 'sha256' }), /^\d{6}$/);
  assert.match(computeTotp(RFC_SEED, 59_000, { algorithm: 'sha512' }), /^\d{6}$/);
});
