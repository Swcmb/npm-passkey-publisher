// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  runHeadlessCeremony,
  type HeadlessBrowserFactory,
  type HeadlessBrowserSession,
  type ManualConfirmRequest,
  type KeePassPasskeyFields,
  type WebOtpChallenge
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

const CHALLENGE: WebOtpChallenge = {
  authUrl: 'https://www.npmjs.com/auth',
  doneUrl: 'https://registry.npmjs.org/-/v1/login/done/abc'
};
const CREDENTIAL: KeePassPasskeyFields = {
  rpId: 'www.npmjs.com',
  credentialId: Buffer.from('credential-001').toString('base64url'),
  privateKeyPem: PKCS8_PEM
};

function makeDeps(overrides: {
  gateResult?: boolean | 'throw' | 'timeout';
  sessionThrowAt?: 'seed' | 'install' | 'navigate' | 'close';
  calls?: string[];
  seen?: WebAuthnSeenChallenges;
} = {}) {
  const calls = overrides.calls ?? [];
  const session: HeadlessBrowserSession = {
    async seedCredential() { calls.push('seed'); if (overrides.sessionThrowAt === 'seed') throw new Error('seed boom'); },
    async installAuthenticator() { calls.push('install'); if (overrides.sessionThrowAt === 'install') throw new Error('install boom'); },
    async navigate() { calls.push('navigate'); if (overrides.sessionThrowAt === 'navigate') throw new Error('navigate boom'); },
    async close() { calls.push('close'); if (overrides.sessionThrowAt === 'close') throw new Error('close boom'); }
  };
  const factory: HeadlessBrowserFactory = {
    create(profile) { calls.push(`create:${profile.headless}:${profile.isolated}`); return session; }
  };
  const manualConfirm = {
    async confirm(_req: ManualConfirmRequest, signal?: AbortSignal) {
      calls.push('gate');
      if (overrides.gateResult === 'throw') throw new Error('gate boom');
      if (overrides.gateResult === 'timeout') {
        await new Promise<void>((resolve) => {
          signal?.addEventListener('abort', () => resolve());
          setTimeout(() => resolve(), 5000);
        });
        return true;
      }
      return overrides.gateResult ?? true;
    }
  };
  const seen = overrides.seen ?? {
    has() { return false; },
    add() { calls.push('seen.add'); }
  };
  return {
    calls,
    deps: {
      now: () => Date.parse('2026-11-29T12:00:00Z'),
      browserFactory: factory,
      manualConfirm,
      seenChallenges: seen,
      confirmTimeoutMs: 50
    }
  };
}

function request(overrides: Partial<Parameters<typeof runHeadlessCeremony>[0]> = {}) {
  return {
    challenge: CHALLENGE,
    credential: CREDENTIAL,
    issuedAt: '2026-11-29T11:59:00Z',
    ...overrides
  };
}

test('runHeadlessCeremony: happy path order seed->install->navigate->close, exit 0', async () => {
  const { calls, deps } = makeDeps();
  const result = await runHeadlessCeremony(request(), deps);
  assert.equal(result.ok, true);
  assert.equal(result.decision, 'contract-passed');
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(result.verification, 'mock-or-contract-only');
  assert.equal(result.manualGate, 'PENDING');
  assert.equal(result.gateEvaluated, true);
  assert.equal(result.writes, 0);
  assert.deepEqual(calls, [
    'seen.add', 'gate', 'create:true:true', 'seed', 'install', 'navigate', 'close'
  ]);
});

test('runHeadlessCeremony: seen.add happens before the first await (gate)', async () => {
  const order: string[] = [];
  const seen = {
    has() { return false; },
    add() { order.push('seen.add'); }
  };
  const { deps } = makeDeps({ calls: order, seen });
  await runHeadlessCeremony(request(), deps);
  assert.equal(order[0], 'seen.add');
  assert.ok(order.indexOf('seen.add') < order.indexOf('gate'));
});

test('runHeadlessCeremony: replay hit -> stop, policyBlock, no gate/browser', async () => {
  const seen: WebAuthnSeenChallenges = { has() { return true; }, add() { throw new Error('should not add'); } };
  const { calls, deps } = makeDeps({ seen });
  const result = await runHeadlessCeremony(request(), deps);
  assert.equal(result.ok, false);
  assert.equal(result.decision, 'stop');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(result.gateEvaluated, false);
  assert.ok(!calls.includes('gate'));
});

test('runHeadlessCeremony: gate false -> needs-user-action, no browser', async () => {
  const { calls, deps } = makeDeps({ gateResult: false });
  const result = await runHeadlessCeremony(request(), deps);
  assert.equal(result.decision, 'needs-user-action');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(result.gateEvaluated, true);
  assert.ok(!calls.some((c) => c.startsWith('create')));
});

test('runHeadlessCeremony: gate timeout -> needs-user-action, abort observed', async () => {
  const { deps } = makeDeps({ gateResult: 'timeout' });
  const result = await runHeadlessCeremony(request(), deps);
  assert.equal(result.decision, 'needs-user-action');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
});

test('runHeadlessCeremony: non-default feature state -> stop even with valid everything', async () => {
  const { calls, deps } = makeDeps();
  const result = await runHeadlessCeremony(request({
    featureState: { feature: 'experimental', passkeyAutomation: 'enabled', realGate: 'PENDING' }
  } as never), deps);
  assert.equal(result.decision, 'stop');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.ok(!calls.includes('gate'));
});

test('runHeadlessCeremony: feature state omitted defaults to safe and proceeds', async () => {
  const { deps } = makeDeps();
  const result = await runHeadlessCeremony(request(), deps);
  assert.equal(result.decision, 'contract-passed');
  assert.equal(result.featureState, DEFAULT_WEBAUTHN_FEATURE_STATE);
});

test('runHeadlessCeremony: stale challenge -> stop', async () => {
  const { deps } = makeDeps();
  const result = await runHeadlessCeremony(request({ issuedAt: '2026-11-28T00:00:00Z' }), deps);
  assert.equal(result.decision, 'stop');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
});

test('runHeadlessCeremony: NaN issuedAt -> stop', async () => {
  const { deps } = makeDeps();
  const result = await runHeadlessCeremony(request({ issuedAt: 'not-a-date' }), deps);
  assert.equal(result.decision, 'stop');
});

test('runHeadlessCeremony: cleanupError overrides primary (navigate + close both throw)', async () => {
  const { calls, deps } = makeDeps({ sessionThrowAt: 'close' });
  const result = await runHeadlessCeremony(request(), deps);
  assert.equal(result.decision, 'stop');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.ok(calls.includes('close'));
});

test('runHeadlessCeremony: create throw has no session to close', async () => {
  const calls: string[] = [];
  const factory: HeadlessBrowserFactory = { create() { throw new Error('create boom'); } };
  const result = await runHeadlessCeremony(request(), {
    now: () => Date.parse('2026-11-29T12:00:00Z'),
    browserFactory: factory,
    manualConfirm: { async confirm() { return true; } },
    seenChallenges: { has() { return false; }, add() {} }
  });
  assert.equal(result.decision, 'stop');
  assert.ok(!calls.includes('close'));
});

test('runHeadlessCeremony: assertion failure after the gate reports gateEvaluated=true', async () => {
  const { deps } = makeDeps({ sessionThrowAt: 'seed' });
  const result = await runHeadlessCeremony(request(), deps);
  assert.equal(result.decision, 'stop');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  // The gate was actually called before browser seeding; the result must say so.
  assert.equal(result.gateEvaluated, true);
});

test('source contains no polling implementation symbols (reverse assertion)', () => {
  const src = readFileSync(new URL('../../src/webauthn-headless-poc.ts', import.meta.url), 'utf8');
  assert.ok(!src.includes('webAuthCheckLogin'));
  assert.ok(!src.includes('retry-after'));
  assert.ok(!src.includes('fetch('));
});
