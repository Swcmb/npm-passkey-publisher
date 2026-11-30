// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_WEBAUTHN_FEATURE_STATE,
  runWebAuthnCeremony,
  type WebAuthnCeremonyDeps,
  type WebAuthnCeremonyRequest
} from '../../src/webauthn-bridge.js';

const BASE_TIME = Date.parse('2026-11-27T17:40:00.000Z');

function goodRequest(overrides: Partial<WebAuthnCeremonyRequest> = {}): WebAuthnCeremonyRequest {
  return Object.freeze({
    origin: 'https://www.npmjs.com',
    rpId: 'www.npmjs.com',
    challenge: 'challenge-001',
    issuedAt: '2026-11-27T17:39:00.000Z',
    credentialId: 'credential-001',
    algorithm: 'ES256',
    navigation: 'https://www.npmjs.com/',
    ...overrides
  });
}

interface GateFakes {
  events: string[];
  contexts: Array<{ closed: boolean }>;
  stores: Array<{ disposed: boolean }>;
  deps: WebAuthnCeremonyDeps;
}

function makeFakes(overrides: Partial<WebAuthnCeremonyDeps> = {}): GateFakes {
  const events: string[] = [];
  const contexts: Array<{ closed: boolean }> = [];
  const stores: Array<{ disposed: boolean }> = [];
  const deps: WebAuthnCeremonyDeps = {
    now: () => BASE_TIME,
    seenChallenges: new Set<string>(),
    profile: Object.freeze({ headless: true, isolated: true }),
    createBrowserContext: () => {
      events.push('create-context');
      const context = {
        closed: false,
        close: () => { context.closed = true; events.push('close-context'); }
      };
      contexts.push(context);
      return context;
    },
    createTempStore: () => {
      events.push('create-temp');
      const store = {
        disposed: false,
        write: () => { events.push('write-temp'); },
        dispose: () => { store.disposed = true; events.push('dispose-temp'); }
      };
      stores.push(store);
      return store;
    },
    assertIdentity: () => {
      events.push('assert');
      return { ok: true };
    },
    ...overrides
  };
  return { events, contexts, stores, deps };
}

test('contract: hard feature state cannot be enabled through request, config, manifest, argv, env, or a gate record', () => {
  const attempts: Array<Partial<WebAuthnCeremonyRequest>> = [
    { featureState: { feature: 'production', passkeyAutomation: 'enabled', realGate: 'PASSED' } as unknown as WebAuthnCeremonyRequest['featureState'] },
    { featureState: { feature: 'experimental', passkeyAutomation: 'disabled', realGate: 'PENDING', productionEnabled: true } as unknown as WebAuthnCeremonyRequest['featureState'] },
    { config: { passkeyAutomation: 'enabled' } },
    { manifest: { realGate: 'passed' } },
    { argv: ['--enable-passkey-automation'] },
    { env: { PASSKEY_AUTOMATION: 'enabled' } },
    { gateRecord: { authorized: true, result: 'passed' } }
  ];
  for (const [index, attempt] of attempts.entries()) {
    const fake = makeFakes();
    const result = runWebAuthnCeremony(goodRequest(attempt), fake.deps);
    assert.equal(result.decision, 'stop', `attempt ${index}`);
    assert.equal(result.exitCode, 3);
    assert.equal(result.featureState.feature, 'experimental');
    assert.equal(result.featureState.passkeyAutomation, 'disabled');
    assert.equal(result.featureState.realGate, 'PENDING');
    assert.deepEqual(fake.events, []);
  }
});

test('contract: one-time challenge is single-use across ceremonies', () => {
  const seen = new Set<string>();
  const first = makeFakes({ seenChallenges: seen });
  const second = makeFakes({ seenChallenges: seen });

  const firstResult = runWebAuthnCeremony(goodRequest(), first.deps);
  const secondResult = runWebAuthnCeremony(goodRequest(), second.deps);

  assert.equal(firstResult.decision, 'needs-user-action');
  assert.equal(secondResult.decision, 'stop');
  assert.equal(seen.size, 1);
  assert.ok(!seen.has('challenge-001'));
  assert.ok(![...seen].some((value) => value.includes('challenge-001')));
  assert.match(secondResult.error ?? '', /challenge/i);
  assert.deepEqual(first.events, ['create-context', 'create-temp', 'assert', 'close-context', 'dispose-temp']);
  assert.deepEqual(second.events, []);
});

test('contract: the same challenge cannot be replayed with a newer issuedAt', () => {
  const seen = new Set<string>();
  const first = makeFakes({ seenChallenges: seen });
  const replay = makeFakes({ seenChallenges: seen });

  const firstResult = runWebAuthnCeremony(goodRequest(), first.deps);
  const replayResult = runWebAuthnCeremony(goodRequest({
    issuedAt: '2026-11-27T17:39:30.000Z'
  }), replay.deps);

  assert.equal(firstResult.decision, 'needs-user-action');
  assert.equal(replayResult.decision, 'stop');
  assert.equal(replayResult.exitCode, 3);
  assert.match(replayResult.error ?? '', /challenge/i);
  assert.deepEqual(replay.events, []);
});

test('contract: user presence or visible UI requirement returns needs-user-action without a browser', () => {
  for (const flag of ['userPresenceRequired', 'visibleUiRequired'] as const) {
    const fake = makeFakes();
    const result = runWebAuthnCeremony(goodRequest({ [flag]: true }), fake.deps);
    assert.equal(result.decision, 'needs-user-action');
    assert.equal(result.exitCode, 4);
    assert.deepEqual(fake.events, []);
  }
});

test('contract: assertion failure still closes browser context and disposes temp material', () => {
  for (const outcome of [
    { ok: false, reason: 'authenticator refused' },
    { ok: false }
  ]) {
    const fake = makeFakes({ assertIdentity: () => {
      fake.events.push('assert');
      return outcome;
    } });
    const result = runWebAuthnCeremony(goodRequest(), fake.deps);
    assert.equal(result.decision, 'stop');
    assert.equal(result.exitCode, 3);
    assert.deepEqual(fake.events, ['create-context', 'create-temp', 'assert', 'close-context', 'dispose-temp']);
    assert.equal(fake.contexts[0]?.closed, true);
    assert.equal(fake.stores[0]?.disposed, true);
  }
});

test('contract: non-headless or non-isolated profile is rejected before any side effect', () => {
  for (const profile of [
    { headless: false, isolated: true },
    { headless: true, isolated: false }
  ]) {
    const fake = makeFakes({ profile });
    const result = runWebAuthnCeremony(goodRequest(), fake.deps);
    assert.equal(result.decision, 'stop');
    assert.match(result.error ?? '', /headless|isolated/i);
    assert.deepEqual(fake.events, []);
  }
});

test('contract: default feature state is frozen and never claims real compatibility', () => {
  assert.equal(Object.isFrozen(DEFAULT_WEBAUTHN_FEATURE_STATE), true);
  assert.deepEqual(DEFAULT_WEBAUTHN_FEATURE_STATE, {
    feature: 'experimental',
    passkeyAutomation: 'disabled',
    realGate: 'PENDING'
  });
});
