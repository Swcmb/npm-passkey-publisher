// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyChallenge,
  routeChallenge,
  type ChallengeEvidence,
  type ProviderPolicy,
  type RouteDependencies
} from '../../src/challenge-router.js';

const EVIDENCE: ChallengeEvidence = Object.freeze({
  source: 'contract-observation',
  observedAt: '2026-11-27T17:00:00.000Z',
  signals: Object.freeze(['prompt-label'])
});

function policy(overrides: Partial<ProviderPolicy> = {}): ProviderPolicy {
  return Object.freeze({
    priority: Object.freeze(['existing-session', 'totp', 'password', 'manual', 'ci-oidc', 'passkey']),
    allowPassword: false,
    allowManual: false,
    ciMode: false,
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

test('contract: classify then route each supported challenge kind', () => {
  const cases = [
    { kind: 'none', decision: 'needs-user-action', code: 4 },
    { kind: 'existing-session', decision: 'reuse-existing-session', code: 0 },
    { kind: 'totp', decision: 'use-totp', code: 4 },
    { kind: 'password', decision: 'stop', code: 3 },
    { kind: 'webauthn-passkey', decision: 'stop', code: 3 },
    { kind: 'oidc', decision: 'unsupported', code: 4 },
    { kind: 'manual', decision: 'stop', code: 3 }
  ] as const;

  for (const item of cases) {
    const promptCalls: string[] = [];
    const challenge = classifyChallenge({ kind: item.kind, evidence: EVIDENCE });
    const result = routeChallenge(challenge, policy(), deps({
      securePrompt: () => {
        promptCalls.push('prompt');
        return 'entry-password';
      }
    }));
    assert.equal(result.decision, item.decision, item.kind);
    assert.equal(result.exitCode, item.code, item.kind);
    assert.equal(result.writes, 0, item.kind);
    assert.equal(result.manualGate, 'PENDING', item.kind);
    if (item.kind === 'totp') {
      assert.deepEqual(promptCalls, ['prompt'], item.kind);
    } else {
      assert.deepEqual(promptCalls, [], item.kind);
    }
    assert.doesNotMatch(JSON.stringify(result), /entry-password/, item.kind);
  }
});

test('contract: webauthn passkey route validates identity before the gated state', () => {
  const webauthn = Object.freeze({
    origin: 'https://www.npmjs.com',
    rpId: 'www.npmjs.com',
    challenge: 'challenge-001',
    expectedChallenge: 'challenge-001',
    issuedAt: '2026-11-27T17:39:00.000Z',
    credentialId: 'credential-001',
    expectedCredentialId: 'credential-001'
  });
  const challenge = classifyChallenge({ kind: 'webauthn-passkey', evidence: EVIDENCE, webauthn });

  const gated = routeChallenge(challenge, policy(), deps());
  assert.equal(gated.decision, 'needs-user-action');
  assert.equal(gated.provider, 'passkey');
  assert.match(gated.note ?? '', /gated|experimental/i);

  for (const mismatch of [
    { ...webauthn, origin: 'https://evil.example' },
    { ...webauthn, rpId: 'evil.example' },
    { ...webauthn, challenge: 'challenge-002' },
    { ...webauthn, issuedAt: '2026-11-20T17:39:00.000Z' },
    { ...webauthn, credentialId: 'credential-002' }
  ]) {
    const bad = routeChallenge(
      classifyChallenge({ kind: 'webauthn-passkey', evidence: EVIDENCE, webauthn: mismatch }),
      policy(),
      deps()
    );
    assert.equal(bad.decision, 'stop');
    assert.equal(bad.exitCode, 3);
  }
});

test('contract: OIDC routes only in CI and never satisfies local Stage actions', () => {
  const challenge = classifyChallenge({ kind: 'oidc', evidence: EVIDENCE });
  const ci = routeChallenge(challenge, policy({ ciMode: true }), deps());
  assert.equal(ci.decision, 'use-ci-oidc');
  assert.equal(ci.provider, 'ci-oidc');

  const stage = routeChallenge(challenge, policy({ ciMode: true, localStageAction: true }), deps());
  assert.equal(stage.decision, 'stop');
  assert.equal(stage.exitCode, 3);
  assert.match(stage.error ?? '', /local/i);
});

test('contract: provider scope is disposed once per routing call', () => {
  const scopes: Array<{ disposed: boolean; provider: string }> = [];
  const createProviderScope: NonNullable<RouteDependencies['createProviderScope']> = (provider) => {
    const scope = { disposed: false, provider };
    scopes.push(scope);
    return { scope, dispose: () => { scope.disposed = true; } };
  };

  routeChallenge(classifyChallenge({ kind: 'existing-session', evidence: EVIDENCE }), policy(), deps({ createProviderScope }));
  routeChallenge(classifyChallenge({ kind: 'totp', evidence: EVIDENCE }), policy(), deps({ createProviderScope }));

  assert.equal(scopes.length, 2);
  assert.equal(scopes[0]?.provider, 'existing-session');
  assert.equal(scopes[1]?.provider, 'totp');
  assert.ok(scopes.every((scope) => scope.disposed));
});
