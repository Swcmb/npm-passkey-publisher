// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NPM_LAUNCHER_ALLOWED_ORIGINS,
  parseLauncherInvocation,
  observeWebOtpChallenge,
  adaptPasskeyCredential
} from '../../src/webauthn-headless-poc.js';

// Synthetic PKCS#8 / SPKI vectors generated locally with node:crypto (prime256v1).
// They are test fixtures only — NOT real KeePassXC passkey material.
const PKCS8_PEM = [
  '-----BEGIN PRIVATE KEY-----',
  'MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQggfuSKZcLwH6gKSbG',
  'mQs1/IB7VWY+kIQ++bynF50y+GqhRANCAASLw/yFLX8SUID/RfxYxW/wESCmN2hs',
  'VL8zEIyeT/ESNFpkCyZwpHclrXugl43eE3mtGI6J9gKXMrWRHZyzwLkF',
  '-----END PRIVATE KEY-----'
].join('\n');
const SPKI_PEM = [
  '-----BEGIN PUBLIC KEY-----',
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEi8P8hS1/ElCA/0X8WMVv8BEgpjdo',
  'bFS/MxCMnk/xEjRaZAsmcKR3Ja17oJeN3hN5rRiOifYClzK1kR2cs8C5BQ==',
  '-----END PUBLIC KEY-----'
].join('\n');
const CREDENTIAL_ID = Buffer.from('credential-001').toString('base64url');

test('NPM_LAUNCHER_ALLOWED_ORIGINS contains only npm official HTTPS origins', () => {
  assert.deepEqual([...NPM_LAUNCHER_ALLOWED_ORIGINS].sort(), [
    'https://registry.npmjs.org',
    'https://www.npmjs.com'
  ]);
});

test('parseLauncherInvocation: valid Node launcher argv', () => {
  const result = parseLauncherInvocation({
    argv: ['node', 'launcher.js', 'https://www.npmjs.com/auth?state=abc']
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.origin, 'https://www.npmjs.com');
    assert.equal(result.url, 'https://www.npmjs.com/auth?state=abc');
  }
});

test('parseLauncherInvocation: rejects fewer than 3 tokens with fixed enum', () => {
  const result = parseLauncherInvocation({ argv: ['node', 'launcher.js'] });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'too-few-argv');
});

test('parseLauncherInvocation: rejects non-https with fixed enum', () => {
  const result = parseLauncherInvocation({
    argv: ['node', 'launcher.js', 'http://www.npmjs.com/auth']
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'non-https');
});

test('parseLauncherInvocation: rejects non-allowlisted origin with fixed enum', () => {
  const result = parseLauncherInvocation({
    argv: ['node', 'launcher.js', 'https://evil.example.com/auth']
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'origin-not-allowed');
});

test('parseLauncherInvocation: rejects userinfo and never echoes it in reason', () => {
  const result = parseLauncherInvocation({
    argv: ['node', 'launcher.js', 'https://user:pass@www.npmjs.com/auth']
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.reason, 'userinfo-forbidden');
    // Reason is a fixed enum; it must not echo the raw userinfo string.
    assert.ok(!result.reason.includes('user:pass@'));
    assert.ok(!result.reason.includes('https://'));
  }
});

test('observeWebOtpChallenge: accepts a valid https pair', () => {
  const result = observeWebOtpChallenge({
    authUrl: 'https://www.npmjs.com/auth',
    doneUrl: 'https://registry.npmjs.org/-/v1/login/done/abc'
  });
  assert.equal(result.ok, true);
});

test('observeWebOtpChallenge: normalized distinctness rejects trailing-slash trick', () => {
  const result = observeWebOtpChallenge({
    authUrl: 'https://www.npmjs.com/auth',
    doneUrl: 'https://www.npmjs.com/auth/'
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'urls-not-distinct');
});

test('observeWebOtpChallenge: leaves F6 custom-registry doneUrl untouched', () => {
  const result = observeWebOtpChallenge({
    authUrl: 'https://www.npmjs.com/auth',
    doneUrl: 'https://custom-registry.example.com/-/v1/login/done/abc'
  }, new Set([
    'https://www.npmjs.com',
    'https://custom-registry.example.com'
  ]));
  assert.equal(result.ok, true);
});

test('adaptPasskeyCredential: PKCS#8 + SPKI -> base64url seed', () => {
  const result = adaptPasskeyCredential({
    rpId: 'www.npmjs.com',
    credentialId: CREDENTIAL_ID,
    privateKeyPem: PKCS8_PEM,
    publicKeyPem: SPKI_PEM,
    userHandle: Buffer.from('user-001').toString('base64url')
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.seed.rpId, 'www.npmjs.com');
    assert.equal(result.seed.id, CREDENTIAL_ID);
    assert.equal(result.seed.privateKey.length, 184);
    assert.equal(result.seed.publicKey.length, 122);
    assert.equal(result.seed.signCount, 0);
  }
});

test('adaptPasskeyCredential: derives SPKI when publicKeyPem absent', () => {
  const result = adaptPasskeyCredential({
    rpId: 'www.npmjs.com',
    credentialId: CREDENTIAL_ID,
    privateKeyPem: PKCS8_PEM
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.seed.publicKey.length, 122);
    assert.ok(result.seed.publicKey.length > 0);
  }
});

test('adaptPasskeyCredential: rejects empty credentialId', () => {
  const result = adaptPasskeyCredential({
    rpId: 'www.npmjs.com',
    credentialId: '',
    privateKeyPem: PKCS8_PEM
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'empty-credential-id');
});

test('adaptPasskeyCredential: rejects rpId mismatch', () => {
  const result = adaptPasskeyCredential({
    rpId: 'evil.example.com',
    credentialId: CREDENTIAL_ID,
    privateKeyPem: PKCS8_PEM
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'rp-id-mismatch');
});

test('adaptPasskeyCredential: rejects malformed PEM with fixed enum, no key leak', () => {
  const result = adaptPasskeyCredential({
    rpId: 'www.npmjs.com',
    credentialId: CREDENTIAL_ID,
    privateKeyPem: 'not a pem block'
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.reason, 'malformed-pem');
    assert.ok(!result.reason.includes('-----'));
  }
});

test('adaptPasskeyCredential: reasons never contain key material', () => {
  const result = adaptPasskeyCredential({
    rpId: 'www.npmjs.com',
    credentialId: CREDENTIAL_ID,
    privateKeyPem: '-----BEGIN PRIVATE KEY-----\nSECRETMATERIAL\n-----END PRIVATE KEY-----'
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(!JSON.stringify(result).includes('SECRETMATERIAL'));
});

test('adaptPasskeyCredential: rejects a decodable-but-invalid supplied PUBLIC KEY body', () => {
  const badSpki = '-----BEGIN PUBLIC KEY-----\nR0FSQkFHRQ==\n-----END PUBLIC KEY-----';
  const result = adaptPasskeyCredential({
    rpId: 'www.npmjs.com',
    credentialId: CREDENTIAL_ID,
    privateKeyPem: PKCS8_PEM,
    publicKeyPem: badSpki
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.reason, 'public-key-derivation-failed');
    assert.ok(!JSON.stringify(result).includes('R0FSQkFHRQ'));
  }
});

test('adaptPasskeyCredential: rejects a decodable-but-invalid PKCS#8 body even with a valid public key', () => {
  const result = adaptPasskeyCredential({
    rpId: 'www.npmjs.com',
    credentialId: CREDENTIAL_ID,
    privateKeyPem: '-----BEGIN PRIVATE KEY-----\nR0FSQkFHRQ==\n-----END PRIVATE KEY-----',
    publicKeyPem: SPKI_PEM
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'unsupported-key-format');
});
