// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  digestOfFile,
  digestsEqual,
  fileMatchesDigest,
  parseDigest,
  sha256OfFile,
  toPrefixedDigest,
  toSriDigest
} from '../../src/tarball-digest.js';

/** Well-known vectors: the digest of the empty byte string. */
const EMPTY_SHA256_HEX = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const EMPTY_SHA256_SRI = 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=';
const EMPTY_SHA512_HEX =
  'cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce'
  + '47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e';
const EMPTY_SHA512_SRI = 'sha512-z4PhNX7vuL3xVChQ1m2AB9Yg5AULVxXcg/SpIdNs6c5H0NE8XYXysP+DGNKHfuwvY7kxvUdBeoGlODJ6+SfaPg==';

function withTempFile(content: Buffer | string, run: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'digest-'));
  try {
    const path = join(dir, 'artifact.tgz');
    writeFileSync(path, content);
    run(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('parses prefixed and SRI forms of both algorithms', () => {
  assert.deepEqual(parseDigest(`sha256:${EMPTY_SHA256_HEX}`), { algorithm: 'sha256', hex: EMPTY_SHA256_HEX });
  assert.deepEqual(parseDigest(EMPTY_SHA256_SRI), { algorithm: 'sha256', hex: EMPTY_SHA256_HEX });
  assert.deepEqual(parseDigest(`sha512:${EMPTY_SHA512_HEX}`), { algorithm: 'sha512', hex: EMPTY_SHA512_HEX });
  assert.deepEqual(parseDigest(EMPTY_SHA512_SRI), { algorithm: 'sha512', hex: EMPTY_SHA512_HEX });
});

test('rejects malformed, truncated and unknown digests instead of guessing', () => {
  for (const bad of [
    '',
    'sha256:',
    'sha256:abc',
    `sha256:${EMPTY_SHA256_HEX}0`,
    `md5:${EMPTY_SHA256_HEX}`,
    EMPTY_SHA256_SRI.slice(0, -1),
    'sha256-not-base64!!',
    undefined,
    null,
    42
  ]) {
    assert.equal(parseDigest(bad), undefined, `expected rejection for ${String(bad)}`);
  }
});

test('round-trips hex and SRI representations', () => {
  const parsed = parseDigest(`sha256:${EMPTY_SHA256_HEX}`);
  assert.ok(parsed !== undefined);
  assert.equal(toSriDigest(parsed), EMPTY_SHA256_SRI);
  assert.equal(toPrefixedDigest(parsed), `sha256:${EMPTY_SHA256_HEX}`);
  assert.deepEqual(parseDigest(toSriDigest(parsed)), parsed);
});

test('compares across representations but never across algorithms', () => {
  assert.equal(digestsEqual(`sha256:${EMPTY_SHA256_HEX}`, EMPTY_SHA256_SRI), true);
  assert.equal(digestsEqual(EMPTY_SHA256_SRI, `sha256:${EMPTY_SHA256_HEX}`), true);
  assert.equal(digestsEqual(`sha256:${'0'.repeat(64)}`, EMPTY_SHA256_SRI), false);
  // Different algorithms are incomparable, not "not equal".
  assert.equal(digestsEqual(`sha256:${EMPTY_SHA256_HEX}`, EMPTY_SHA512_SRI), undefined);
  assert.equal(digestsEqual('garbage', EMPTY_SHA256_SRI), undefined);
});

test('reads the exact bytes and matches the known empty-file vector', () => {
  withTempFile('', (path) => {
    assert.equal(sha256OfFile(path), `sha256:${EMPTY_SHA256_HEX}`);
    assert.deepEqual(digestOfFile(path, 'sha512'), { algorithm: 'sha512', hex: EMPTY_SHA512_HEX });
    assert.equal(fileMatchesDigest(path, `sha256:${EMPTY_SHA256_HEX}`), true);
    assert.equal(fileMatchesDigest(path, EMPTY_SHA256_SRI), true);
    assert.equal(fileMatchesDigest(path, `sha256:${'0'.repeat(64)}`), false);
  });
});

test('a single changed byte changes the digest', () => {
  withTempFile('a', (path) => {
    const a = sha256OfFile(path);
    withTempFile('b', (other) => {
      assert.notEqual(sha256OfFile(other), a);
      assert.equal(fileMatchesDigest(other, a), false);
    });
  });
});

test('an unreadable file throws rather than inventing a digest', () => {
  assert.throws(() => sha256OfFile(join(tmpdir(), 'definitely-missing-artifact.tgz')));
});

test('an unparseable approved digest yields undefined, never true', () => {
  withTempFile('payload', (path) => {
    assert.equal(fileMatchesDigest(path, 'sha256:not-a-digest'), undefined);
    assert.equal(fileMatchesDigest(path, 'sha512-z4PhNX7vuL3xVChQ1m2AB9Yg5AULVxXcg/SpIdNs6c5H0NE8XYXysP+DGNKHfuwvY7kxvUdBeoGlODJ6+SfaPg=='), false);
  });
});
