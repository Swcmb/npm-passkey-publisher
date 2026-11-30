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

function goodRequest(): WebAuthnCeremonyRequest {
  return Object.freeze({
    origin: 'https://www.npmjs.com',
    rpId: 'www.npmjs.com',
    challenge: 'challenge-001',
    issuedAt: '2026-11-27T17:39:00.000Z',
    credentialId: 'credential-001',
    algorithm: 'ES256',
    navigation: 'https://www.npmjs.com/'
  });
}

function fakes(overrides: Partial<WebAuthnCeremonyDeps> = {}): WebAuthnCeremonyDeps & {
  events: string[];
  browserContexts: FakeBrowserContext[];
  tempStores: FakeTempStore[];
} {
  const events: string[] = [];
  const browserContexts: FakeBrowserContext[] = [];
  const tempStores: FakeTempStore[] = [];
  const deps: WebAuthnCeremonyDeps = {
    now: () => BASE_TIME,
    seenChallenges: new Set<string>(),
    profile: Object.freeze({ headless: true, isolated: true }),
    createBrowserContext: (profile) => {
      events.push('create-browser-context');
      const context: FakeBrowserContext = {
        profile,
        closed: false,
        close: () => {
          context.closed = true;
          events.push('close-browser-context');
        }
      };
      browserContexts.push(context);
      return context;
    },
    createTempStore: () => {
      events.push('create-temp-store');
      const store: FakeTempStore = {
        disposed: false,
        files: new Map<string, string>(),
        write: (name, value) => {
          store.files.set(name, value);
        },
        dispose: () => {
          store.disposed = true;
          events.push('dispose-temp-store');
        }
      };
      tempStores.push(store);
      return store;
    },
    assertIdentity: (identity) => {
      events.push(`assert:${identity.credentialId}:${identity.algorithm}`);
      return Object.freeze({ ok: true });
    },
    ...overrides
  };
  return { ...deps, events, browserContexts, tempStores };
}

interface FakeBrowserContext {
  profile: { headless: boolean; isolated: boolean };
  closed: boolean;
  close: () => void;
}

interface FakeTempStore {
  disposed: boolean;
  files: Map<string, string>;
  write: (name: string, value: string) => void;
  dispose: () => void;
}

test('contract: valid gated ceremony returns a mock-only gated result and cleans injected resources', () => {
  const input = fakes();
  const result = runWebAuthnCeremony(goodRequest(), input);
  assert.equal(result.ok, false);
  assert.equal(result.decision, 'needs-user-action');
  assert.equal(result.exitCode, 4);
  assert.equal(result.writes, 0);
  assert.equal(result.manualGate, 'PENDING');
  assert.equal(result.verification, 'mock-or-contract-only');
  assert.equal(result.featureState.feature, 'experimental');
  assert.equal(result.featureState.passkeyAutomation, 'disabled');
  assert.equal(result.featureState.realGate, 'PENDING');
  assert.deepEqual(input.events, [
    'create-browser-context',
    'create-temp-store',
    'assert:credential-001:ES256',
    'close-browser-context',
    'dispose-temp-store'
  ]);
  assert.equal(input.browserContexts[0]?.closed, true);
  assert.equal(input.tempStores[0]?.disposed, true);
  assert.equal(input.tempStores[0]?.files.size, 0);
  assert.deepEqual(DEFAULT_WEBAUTHN_FEATURE_STATE, Object.freeze({
    feature: 'experimental',
    passkeyAutomation: 'disabled',
    realGate: 'PENDING'
  }));
});
