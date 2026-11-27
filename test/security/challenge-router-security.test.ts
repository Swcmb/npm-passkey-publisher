// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyChallenge, routeChallenge, type ProviderPolicy, type RouteDependencies } from '../../src/challenge-router.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';

const EVIDENCE = Object.freeze({
  source: 'security-observation',
  observedAt: '2026-11-27T17:00:00.000Z',
  signals: Object.freeze(['prompt-label'])
});

function policy(overrides: Partial<ProviderPolicy> = {}): ProviderPolicy {
  return Object.freeze({
    priority: Object.freeze(['existing-session', 'totp', 'webauthn-passkey', 'manual', 'ci-oidc']),
    allowPassword: true,
    allowManual: true,
    ciMode: true,
    localStageAction: false,
    ...overrides
  });
}

function deps(overrides: Partial<RouteDependencies> = {}): RouteDependencies {
  return {
    reuseSession: () => ({ ok: true }),
    readTotp: () => ({ ok: true }),
    securePrompt: () => 'entry-password',
    ...overrides
  };
}

function assertNoSentinels(value: string): void {
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    assert.ok(!value.includes(sentinel), `${label} sentinel leaked`);
  }
}

test('security: secret argv and env are rejected before any provider action', () => {
  const cases = [
    deps({ argv: Object.freeze(['--password', 'placeholder']) }),
    deps({ argv: Object.freeze(['--otp=placeholder']) }),
    deps({ env: Object.freeze({ NPM_TOKEN: 'placeholder' }) }),
    deps({ env: Object.freeze({ PATH: TEST_SENTINELS.aws }) })
  ];

  for (const item of cases) {
    const result = routeChallenge(classifyChallenge({ kind: 'totp', evidence: EVIDENCE }), policy(), item);
    assert.equal(result.decision, 'stop');
    assert.equal(result.exitCode, 3);
    assert.match(result.error ?? '', /\[REDACTED\]/);
    assertNoSentinels(JSON.stringify(result));
  }
});

test('security: prompt secrets are invoked only by secret routes and never enter results', () => {
  for (const kind of ['totp'] as const) {
    const calls: string[] = [];
    const result = routeChallenge(classifyChallenge({ kind, evidence: EVIDENCE }), policy(), deps({
      securePrompt: () => {
        calls.push('prompt');
        return TEST_SENTINELS.openai;
      },
      reuseSession: () => { calls.push('reuse-session'); return { ok: true }; },
      readTotp: () => { calls.push('read-totp'); return { ok: true }; }
    }));

    assert.deepEqual(calls, kind === 'totp' ? ['prompt', 'read-totp'] : [], kind);
    assertNoSentinels(JSON.stringify(result));
  }
});

test('security: unknown, ambiguous, and none challenges select no provider and perform no writes', () => {
  for (const kind of ['unknown', 'ambiguous', 'none'] as const) {
    const calls: string[] = [];
    const result = routeChallenge(
      classifyChallenge({ kind, evidence: EVIDENCE }),
      policy({ priority: Object.freeze(['manual', 'passkey']) }),
      deps({
        reuseSession: () => { calls.push('reuse-session'); return { ok: true }; },
        readTotp: () => { calls.push('read-totp'); return { ok: true }; }
      })
    );
    assert.equal(result.provider, undefined, kind);
    assert.equal(result.exitCode, 4, kind);
    assert.equal(result.writes, 0, kind);
    assert.deepEqual(calls, [], kind);
  }
});

test('security: passkey cannot substitute for TOTP, recovery-code, or password', () => {
  for (const kind of ['totp', 'recovery-code', 'password'] as const) {
    const substitutionPolicy = policy({
      priority: Object.freeze(['totp', 'password', 'recovery-code'])
    });
    const result = routeChallenge(
      classifyChallenge({ kind, evidence: EVIDENCE }),
      substitutionPolicy,
      deps({ preferPasskey: true } as RouteDependencies)
    );
    assert.equal(result.decision, 'stop', kind);
    assert.equal(result.exitCode, 3, kind);
    assert.match(result.error ?? '', /substitut/i, kind);
  }
});

test('security: OIDC cannot replace local Stage approve/reject', () => {
  const challenge = classifyChallenge({ kind: 'oidc', evidence: EVIDENCE });
  for (const action of ['approve', 'reject']) {
    const result = routeChallenge(challenge, policy({ localStageAction: true }), deps());
    assert.equal(result.decision, 'stop', action);
    assert.equal(result.provider, undefined, action);
    assert.equal(result.exitCode, 3, action);
  }
});

test('security: provider scopes are created and disposed per routing call', () => {
  const scopes: Array<{ disposed: boolean; provider: string }> = [];
  const createProviderScope: NonNullable<RouteDependencies['createProviderScope']> = (provider) => {
    const scope = { disposed: false, provider };
    scopes.push(scope);
    return { scope, dispose: () => { scope.disposed = true; } };
  };

  routeChallenge(classifyChallenge({ kind: 'existing-session', evidence: EVIDENCE }), policy(), deps({ createProviderScope }));
  routeChallenge(classifyChallenge({ kind: 'oidc', evidence: EVIDENCE }), policy(), deps({ createProviderScope }));

  assert.equal(scopes.length, 2);
  assert.notEqual(scopes[0], scopes[1]);
  assert.ok(scopes.every((scope) => scope.disposed));
});
