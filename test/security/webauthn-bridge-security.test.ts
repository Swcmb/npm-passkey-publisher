// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  runWebAuthnCeremony,
  type WebAuthnCeremonyDeps,
  type WebAuthnCeremonyRequest
} from '../../src/webauthn-bridge.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';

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

interface SecurityFakes {
  events: string[];
  captured: string[];
  deps: WebAuthnCeremonyDeps;
}

function makeFakes(overrides: Partial<WebAuthnCeremonyDeps> = {}): SecurityFakes {
  const events: string[] = [];
  const captured: string[] = [];
  const deps: WebAuthnCeremonyDeps = {
    now: () => BASE_TIME,
    seenChallenges: new Set<string>(),
    profile: Object.freeze({ headless: true, isolated: true }),
    createBrowserContext: () => {
      events.push('create-context');
      return { close: () => { events.push('close-context'); } };
    },
    createTempStore: () => {
      events.push('create-temp');
      return {
        write: (name, value) => { events.push('write-temp'); captured.push(name, value); },
        dispose: () => { events.push('dispose-temp'); }
      };
    },
    assertIdentity: (identity) => {
      events.push('assert');
      captured.push(identity.credentialId, identity.algorithm);
      return { ok: true };
    },
    ...overrides
  };
  return { events, captured, deps };
}

function assertNoSentinels(value: string): void {
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    assert.ok(!value.includes(sentinel), `${label} sentinel leaked`);
  }
}

test('security: WebAuthn results and injected boundaries contain no sentinel leakage', () => {
  const fake = makeFakes();
  const result = runWebAuthnCeremony(goodRequest({
    argv: [TEST_SENTINELS.openai],
    env: { NPM_TOKEN: TEST_SENTINELS.github }
  }), fake.deps);

  assert.equal(result.exitCode, 3);
  assert.match(JSON.stringify(result), /\[REDACTED\]/);
  assertNoSentinels(JSON.stringify(result));
  assertNoSentinels(JSON.stringify(fake.captured));
  assert.deepEqual(fake.events, []);
});

test('security: challenge values and assertion material are never stored in temp files or results', () => {
  const fake = makeFakes({
    assertIdentity: () => ({
      ok: false,
      reason: `assertion ${TEST_SENTINELS.jwt} for one-time value`
    })
  });
  const result = runWebAuthnCeremony(goodRequest(), fake.deps);

  assert.equal(result.exitCode, 3);
  assertNoSentinels(JSON.stringify(result));
  assert.ok(!JSON.stringify(result).includes('challenge-001'));
  assertNoSentinels(JSON.stringify(fake.captured));
  assert.ok(!fake.captured.includes('challenge-001'));
  assert.deepEqual(fake.events, ['create-context', 'create-temp', 'close-context', 'dispose-temp']);
});

test('security: every WebAuthn exit path closes the context and disposes temporary material', () => {
  const outcomes: Array<{ request: WebAuthnCeremonyRequest; assertOk: boolean; expected: readonly string[] }> = [
    { request: goodRequest(), assertOk: true, expected: ['create-context', 'create-temp', 'assert', 'close-context', 'dispose-temp'] },
    { request: goodRequest(), assertOk: false, expected: ['create-context', 'create-temp', 'assert', 'close-context', 'dispose-temp'] },
    { request: goodRequest({ origin: 'https://evil.example' }), assertOk: true, expected: [] }
  ];

  for (const outcome of outcomes) {
    const fake = makeFakes({ assertIdentity: () => {
      fake.events.push('assert');
      return { ok: outcome.assertOk };
    } });
    runWebAuthnCeremony(outcome.request, fake.deps);
    assert.deepEqual(fake.events, outcome.expected);
    const contextCloses = fake.events.filter((event) => event === 'close-context').length;
    const tempDisposals = fake.events.filter((event) => event === 'dispose-temp').length;
    assert.equal(contextCloses, tempDisposals);
    assert.ok(contextCloses <= 1);
  }
});

test('security: WebAuthn cleanup failure is redacted and temp material is still disposed', () => {
  const fake = makeFakes({
    createBrowserContext: () => {
      fake.events.push('create-context');
      return {
        close: () => {
          fake.events.push('close-context');
          throw new Error(`cleanup failed with ${TEST_SENTINELS.github}`);
        }
      };
    }
  });

  const result = runWebAuthnCeremony(goodRequest(), fake.deps);

  assert.equal(result.decision, 'stop');
  assert.equal(result.exitCode, 3);
  assert.match(result.error ?? '', /\[REDACTED\]/);
  assertNoSentinels(JSON.stringify(result));
  assert.deepEqual(fake.events, ['create-context', 'create-temp', 'assert', 'close-context', 'dispose-temp']);
});

test('security: WebAuthn bridge source contains no real browser, network, registry, or write boundary', () => {
  const source = readFileSync('src/webauthn-bridge.ts', 'utf8');
  const forbidden = [
    /playwright/i,
    /puppeteer/i,
    /\bchromium\b/i,
    /\bfirefox\b/i,
    /\bwebkit\b/i,
    /child_process/i,
    /\bfetch\s*\(/,
    /\bhttps?\.request\b/,
    /npm\s+publish/i,
    /localStorage/i,
    /writeFile/i,
    /\bopen\s*\(/
  ];
  for (const pattern of forbidden) {
    assert.doesNotMatch(source, pattern, String(pattern));
  }
  assert.match(source, /SPDX-License-Identifier: GPL-3\.0-or-later/);
});
