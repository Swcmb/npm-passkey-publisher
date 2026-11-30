// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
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

interface FakeSurface {
  events: string[];
  contextClosed: () => boolean;
  tempDisposed: () => boolean;
  deps: WebAuthnCeremonyDeps;
}

function makeFakes(): FakeSurface {
  const events: string[] = [];
  let contextClosed = false;
  let tempDisposed = false;
  const deps: WebAuthnCeremonyDeps = {
    now: () => BASE_TIME,
    seenChallenges: new Set<string>(),
    profile: Object.freeze({ headless: true, isolated: true }),
    createBrowserContext: () => {
      events.push('create-context');
      return { close: () => { contextClosed = true; events.push('close-context'); } };
    },
    createTempStore: () => {
      events.push('create-temp');
      return {
        write: () => { events.push('write-temp'); },
        dispose: () => { tempDisposed = true; events.push('dispose-temp'); }
      };
    },
    assertIdentity: () => {
      events.push('assert');
      return { ok: true };
    }
  };
  return { events, contextClosed: () => contextClosed, tempDisposed: () => tempDisposed, deps };
}

test('contract: validation mismatches are rejected before assertion, temp write, or context creation', () => {
  const cases: Array<{ label: string; patch: Partial<WebAuthnCeremonyRequest>; pattern: RegExp }> = [
    { label: 'wrong origin', patch: { origin: 'https://evil.example' }, pattern: /origin/i },
    { label: 'wrong RP ID', patch: { rpId: 'evil.example' }, pattern: /rp id/i },
    { label: 'stale challenge', patch: { issuedAt: '2026-11-20T17:39:00.000Z' }, pattern: /stale/i },
    { label: 'wrong credential ID', patch: { credentialId: 'credential-002' }, pattern: /credential/i },
    { label: 'unsupported algorithm', patch: { algorithm: 'RS256' }, pattern: /algorithm/i },
    { label: 'unexpected navigation', patch: { navigation: 'https://evil.example/' }, pattern: /navigation/i }
  ];
  for (const item of cases) {
    const fake = makeFakes();
    const result = runWebAuthnCeremony({ ...goodRequest(), ...item.patch }, fake.deps);
    assert.equal(result.ok, false, item.label);
    assert.equal(result.decision, 'stop', item.label);
    assert.equal(result.exitCode, 3, item.label);
    assert.equal(result.writes, 0, item.label);
    assert.match(result.error ?? '', item.pattern, item.label);
    assert.deepEqual(fake.events, [], item.label);
    assert.equal(fake.contextClosed(), false, item.label);
    assert.equal(fake.tempDisposed(), false, item.label);
  }
});
