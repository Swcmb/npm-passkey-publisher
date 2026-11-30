// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLauncherInvocation,
  observeWebOtpChallenge,
  adaptPasskeyCredential,
  runHeadlessCeremony,
  type HeadlessBrowserFactory
} from '../../src/webauthn-headless-poc.js';
import {
  DEFAULT_WEBAUTHN_FEATURE_STATE,
  type WebAuthnSeenChallenges
} from '../../src/webauthn-bridge.js';
import { EXIT_CODES } from '../../src/exit-codes.js';

const PKCS8_PEM = [
  '-----BEGIN PRIVATE KEY-----',
  'MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQggfuSKZcLwH6gKSbG',
  'mQs1/IB7VWY+kIQ++bynF50y+GqhRANCAASLw/yFLX8SUID/RfxYxW/wESCmN2hs',
  'VL8zEIyeT/ESNFpkCyZwpHclrXugl43eE3mtGI6J9gKXMrWRHZyzwLkF',
  '-----END PRIVATE KEY-----'
].join('\n');
const CREDENTIAL_ID = Buffer.from('credential-001').toString('base64url');
const USER_HANDLE = Buffer.from('secret-user-handle').toString('base64url');

test('security: launcher failure reasons never contain URL, query, or userinfo', () => {
  const inputs = [
    ['node', 'launcher.js', 'https://evil.example.com/auth?token=SECRET123'],
    ['node', 'launcher.js', 'https://u:p@www.npmjs.com/auth?k=SECRET456'],
    ['node', 'launcher.js', 'http://www.npmjs.com/auth']
  ];
  for (const argv of inputs) {
    const result = parseLauncherInvocation({ argv });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.ok(!JSON.stringify(result).includes('SECRET'));
      assert.ok(!JSON.stringify(result).includes('https://'));
      assert.ok(!JSON.stringify(result).includes('token='));
    }
  }
});

test('security: challenge observation rejects arbitrary origin (fail-closed)', () => {
  const result = observeWebOtpChallenge({
    authUrl: 'https://attacker.example.com/auth',
    doneUrl: 'https://registry.npmjs.org/done'
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'origin-not-allowed');
});

test('security: PEM/key material never appears in any credential-adapt reason', () => {
  const badPems = [
    '-----BEGIN PRIVATE KEY-----\nSUPERSECRETKEYDATA\n-----END PRIVATE KEY-----',
    'garbage-----BEGIN X-----MORESECRET',
    ''
  ];
  for (const pem of badPems) {
    const result = adaptPasskeyCredential({
      rpId: 'www.npmjs.com',
      credentialId: CREDENTIAL_ID,
      privateKeyPem: pem,
      userHandle: USER_HANDLE
    });
    assert.equal(result.ok, false);
    const serialized = JSON.stringify(result);
    assert.ok(!serialized.includes('SUPERSECRET'));
    assert.ok(!serialized.includes('MORESECRET'));
    assert.ok(!serialized.includes(USER_HANDLE));
  }
});

test('security: production enablement via featureState is blocked', async () => {
  let gateCalled = false;
  const result = await runHeadlessCeremony(
    {
      challenge: { authUrl: 'auth', doneUrl: 'done' },
      credential: { rpId: 'www.npmjs.com', credentialId: CREDENTIAL_ID, privateKeyPem: PKCS8_PEM },
      issuedAt: new Date().toISOString(),
      featureState: { feature: 'production', passkeyAutomation: 'enabled', realGate: 'PENDING' }
    } as never,
    {
      now: () => Date.now(),
      browserFactory: { create() { throw new Error('should not create'); } },
      manualConfirm: { async confirm() { gateCalled = true; return true; } },
      seenChallenges: { has() { return false; }, add() {} }
    }
  );
  assert.equal(result.ok, false);
  assert.equal(result.decision, 'stop');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(gateCalled, false);
});

test('security: no browser created and writes:0 when manual gate rejects', async () => {
  let created = false;
  const result = await runHeadlessCeremony(
    {
      challenge: { authUrl: 'https://www.npmjs.com/auth', doneUrl: 'https://registry.npmjs.org/done' },
      credential: { rpId: 'www.npmjs.com', credentialId: CREDENTIAL_ID, privateKeyPem: PKCS8_PEM },
      issuedAt: new Date().toISOString()
    },
    {
      now: () => Date.now(),
      browserFactory: { create() { created = true; throw new Error('should not create'); } },
      manualConfirm: { async confirm() { return false; } },
      seenChallenges: { has() { return false; }, add() {} }
    }
  );
  assert.equal(result.decision, 'needs-user-action');
  assert.equal(created, false);
  assert.equal(result.writes, 0);
});

test('security: result never echoes credentialId, userHandle, or PEM', async () => {
  const result = await runHeadlessCeremony(
    {
      challenge: { authUrl: 'https://www.npmjs.com/auth', doneUrl: 'https://registry.npmjs.org/done' },
      credential: { rpId: 'www.npmjs.com', credentialId: CREDENTIAL_ID, privateKeyPem: PKCS8_PEM, userHandle: USER_HANDLE },
      issuedAt: new Date().toISOString()
    },
    {
      now: () => Date.now(),
      browserFactory: { create() { throw new Error('create boom with no secret'); } },
      manualConfirm: { async confirm() { return true; } },
      seenChallenges: { has() { return false; }, add() {} }
    }
  );
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(CREDENTIAL_ID));
  assert.ok(!serialized.includes(USER_HANDLE));
  assert.ok(!serialized.includes('SUPERSECRET'));
  assert.equal(result.writes, 0);
});

test('security: seenChallenges is required (type surface) and replay fails closed', async () => {
  const seen: WebAuthnSeenChallenges = { has() { return true; }, add() {} };
  const result = await runHeadlessCeremony(
    {
      challenge: { authUrl: 'https://www.npmjs.com/auth', doneUrl: 'https://registry.npmjs.org/done' },
      credential: { rpId: 'www.npmjs.com', credentialId: CREDENTIAL_ID, privateKeyPem: PKCS8_PEM },
      issuedAt: new Date().toISOString()
    },
    {
      now: () => Date.now(),
      browserFactory: { create() { throw new Error('should not create'); } } as HeadlessBrowserFactory,
      manualConfirm: { async confirm() { return true; } },
      seenChallenges: seen
    }
  );
  assert.equal(result.decision, 'stop');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
});

test('security: exception text from an injected browser is never echoed into the result', async () => {
  const secretMsg = `credential ${CREDENTIAL_ID} key=GARBAGEKEY https://www.npmjs.com/auth?token=SECRET123`;
  const result = await runHeadlessCeremony(
    {
      challenge: { authUrl: 'https://www.npmjs.com/auth', doneUrl: 'https://registry.npmjs.org/done' },
      credential: { rpId: 'www.npmjs.com', credentialId: CREDENTIAL_ID, privateKeyPem: PKCS8_PEM },
      issuedAt: new Date().toISOString()
    },
    {
      now: () => Date.now(),
      browserFactory: { create() { throw new Error(secretMsg); } },
      manualConfirm: { async confirm() { return true; } },
      seenChallenges: { has() { return false; }, add() {} }
    }
  );
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(CREDENTIAL_ID));
  assert.ok(!serialized.includes('GARBAGEKEY'));
  assert.ok(!serialized.includes('SECRET123'));
  assert.ok(!serialized.includes('token='));
  assert.ok(result.error?.includes('WEBAUTHN POC ASSERTION FAILURE'));
  assert.equal(result.decision, 'stop');
});

test('security: a featureState with a throwing toJSON fails closed instead of rejecting', async () => {
  let gateCalled = false;
  const hostileState = Object.assign({}, DEFAULT_WEBAUTHN_FEATURE_STATE, {
    toJSON() { throw new Error('toJSON boom'); }
  });
  const result = await runHeadlessCeremony(
    {
      challenge: { authUrl: 'https://www.npmjs.com/auth', doneUrl: 'https://registry.npmjs.org/done' },
      credential: { rpId: 'www.npmjs.com', credentialId: CREDENTIAL_ID, privateKeyPem: PKCS8_PEM },
      issuedAt: new Date().toISOString(),
      featureState: hostileState as never
    },
    {
      now: () => Date.now(),
      browserFactory: { create() { throw new Error('should not create'); } },
      manualConfirm: { async confirm() { gateCalled = true; return true; } },
      seenChallenges: { has() { return false; }, add() {} }
    }
  );
  assert.equal(result.decision, 'stop');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(gateCalled, false);
});

test('security: close is awaited even when navigate throws', async () => {
  const calls: string[] = [];
  const result = await runHeadlessCeremony(
    {
      challenge: { authUrl: 'https://www.npmjs.com/auth', doneUrl: 'https://registry.npmjs.org/done' },
      credential: { rpId: 'www.npmjs.com', credentialId: CREDENTIAL_ID, privateKeyPem: PKCS8_PEM },
      issuedAt: new Date().toISOString()
    },
    {
      now: () => Date.now(),
      browserFactory: {
        create() {
          return {
            async seedCredential() { calls.push('seed'); },
            async installAuthenticator() { calls.push('install'); },
            async navigate() { calls.push('navigate'); throw new Error('navigate boom'); },
            async close() { calls.push('close'); }
          };
        }
      },
      manualConfirm: { async confirm() { return true; } },
      seenChallenges: { has() { return false; }, add() {} }
    }
  );
  assert.equal(result.decision, 'stop');
  assert.deepEqual(calls, ['seed', 'install', 'navigate', 'close']);
});
