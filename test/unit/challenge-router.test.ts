// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyChallenge,
  routeChallenge,
  type ChallengeEvidence,
  type ChallengeObservation,
  type ProviderPolicy,
  type RouteDependencies,
  type RoutedChallenge
} from '../../src/challenge-router.js';


function evidence(): ChallengeEvidence {
  return Object.freeze({
    source: 'observed-cli-prompt',
    observedAt: '2026-11-27T17:00:00.000Z',
    signals: Object.freeze(['prompt-label'])
  });
}

function observation(kind: string, overrides: Partial<ChallengeObservation> = {}): ChallengeObservation {
  return Object.freeze({
    kind,
    evidence: evidence(),
    ...overrides
  });
}

function policy(overrides: Partial<ProviderPolicy> = {}): ProviderPolicy {
  return Object.freeze({
    priority: Object.freeze(['existing-session', 'totp', 'password', 'webauthn-passkey', 'manual', 'ci-oidc']),
    allowPassword: false,
    allowManual: false,
    ciMode: false,
    localStageAction: false,
    ...overrides
  });
}

function dependencies(): RouteDependencies & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    reuseSession: () => {
      calls.push('reuse-session');
      return { ok: true };
    },
    readTotp: () => {
      calls.push('read-totp');
      return { ok: true };
    }
  };
}

function routed(overrides: Partial<RoutedChallenge> = {}): RoutedChallenge {
  return Object.freeze({
    kind: 'totp',
    evidence: evidence(),
    ...overrides
  });
}

test('classifyChallenge accepts every supported challenge kind with immutable evidence', () => {
  const cases = [
    { kind: 'none', expected: 'none' },
    { kind: 'existing-session', expected: 'existing-session' },
    { kind: 'totp', expected: 'totp' },
    { kind: 'password', expected: 'password' },
    { kind: 'webauthn-passkey', expected: 'webauthn-passkey' },
    { kind: 'oidc', expected: 'oidc' },
    { kind: 'manual', expected: 'manual' },
    { kind: 'unknown', expected: 'unknown' },
    { kind: 'ambiguous', expected: 'ambiguous' }
  ] as const;

  for (const item of cases) {
    const source = observation(item.kind);
    const classified = classifyChallenge(source);
    assert.equal(classified.kind, item.expected, item.kind);
    assert.equal(classified.evidence, source.evidence, item.kind);
    assert.equal(Object.isFrozen(classified), true, item.kind);
  }
});

test('classifyChallenge aliases the contract terms without provider selection', () => {
  assert.equal(classifyChallenge(observation('native-session')).kind, 'existing-session');
  assert.equal(classifyChallenge(observation('webauthn')).kind, 'webauthn-passkey');
  assert.equal(classifyChallenge(observation('passkey')).kind, 'webauthn-passkey');
});

test('classifyChallenge rejects malformed or conflicted observations as ambiguous', () => {
  const cases = [
    observation(''),
    observation('totp', { evidence: undefined as unknown as ChallengeEvidence }),
    observation('totp', { signals: Object.freeze(['prompt-label', 'totp', 'password']) }),
    observation('totp', {
      evidence: Object.freeze({
        source: 'observed-cli-prompt',
        observedAt: '2026-11-27T17:00:00.000Z',
        signals: Object.freeze(['totp', 'password'])
      }),
      signals: Object.freeze([])
    })
  ];

  for (const source of cases) {
    const classified = classifyChallenge(source);
    assert.equal(classified.kind, 'ambiguous', String(source.kind));
    assert.match(classified.note ?? '', /ambiguous/i);
  }
});

test('routeChallenge reuses a valid existing session before any secret-bearing provider', () => {
  const deps = dependencies();
  const result = routeChallenge(
    routed({ kind: 'existing-session' }),
    policy({ priority: Object.freeze(['totp', 'existing-session']) }),
    deps
  );

  assert.equal(result.decision, 'reuse-existing-session');
  assert.deepEqual(deps.calls, ['reuse-session']);
  assert.equal(result.exitCode, 0);
  assert.equal(result.manualGate, 'PENDING');
});

test('routeChallenge stops safely when session reuse is invalid without secret fallback', () => {
  const deps: RouteDependencies = {
    reuseSession: () => ({ ok: false, reason: 'expired' }),
    readTotp: () => ({ ok: true })
  };
  const result = routeChallenge(routed({ kind: 'existing-session' }), policy(), deps);

  assert.equal(result.decision, 'needs-user-action');
  assert.equal(result.provider, undefined);
  assert.equal(result.exitCode, 4);
});

test('routeChallenge selects TOTP only for a TOTP challenge and rejects token argv', () => {
  const deps = dependencies();
  const result = routeChallenge(routed(), policy(), {
    ...deps,
    securePrompt: () => 'entry-password'
  });

  assert.equal(result.decision, 'use-totp');
  assert.deepEqual(deps.calls, ['read-totp']);
  assert.equal(result.exitCode, 4);
  assert.match(result.note ?? '', /NEEDS_USER_ACTION/i);
  assert.match(result.note ?? '', /mock-or-contract-only/i);

  const blocked = routeChallenge(routed(), policy(), {
    ...deps,
    argv: Object.freeze(['--otp', 'placeholder'])
  });
  assert.equal(blocked.decision, 'stop');
  assert.equal(blocked.exitCode, 3);
  assert.match(blocked.error ?? '', /\[REDACTED\]/);
  assert.doesNotMatch(JSON.stringify(blocked), /placeholder/);
});

test('routeChallenge requires securePrompt for a TOTP secret and stops without one', () => {
  const deps = dependencies();
  const withoutPrompt = routeChallenge(routed(), policy(), deps);
  assert.equal(withoutPrompt.decision, 'needs-user-action');
  assert.equal(withoutPrompt.exitCode, 4);
  assert.deepEqual(deps.calls, []);

  const promptCalls: string[] = [];
  const withPrompt = routeChallenge(routed(), policy(), {
    ...dependencies(),
    securePrompt: () => {
      promptCalls.push('prompt');
      return 'entry-password';
    }
  });
  assert.equal(withPrompt.decision, 'use-totp');
  assert.equal(withPrompt.exitCode, 4);
  assert.deepEqual(promptCalls, ['prompt']);
  assert.doesNotMatch(JSON.stringify(withPrompt), /entry-password/);
});

test('TOTP securePrompt returning empty stops before readTotp or use-totp', () => {
  const calls: string[] = [];
  const result = routeChallenge(routed({ kind: 'totp' }), policy(), {
    securePrompt: () => {
      calls.push('prompt');
      return undefined;
    },
    readTotp: () => {
      calls.push('read-totp');
      return { ok: true };
    }
  });

  assert.equal(result.decision, 'needs-user-action');
  assert.equal(result.exitCode, 4);
  assert.deepEqual(calls, ['prompt']);
});

test('routeChallenge validates matching WebAuthn evidence before the gated route', () => {
  const good = {
    origin: 'https://www.npmjs.com',
    rpId: 'www.npmjs.com',
    challenge: 'challenge-001',
    expectedChallenge: 'challenge-001',
    issuedAt: '2026-11-27T17:39:00.000Z',
    credentialId: 'credential-001',
    expectedCredentialId: 'credential-001'
  };
  const deps = dependencies();
  const result = routeChallenge(
    routed({ kind: 'webauthn-passkey', webauthn: Object.freeze(good) }),
    policy(),
    deps
  );

  assert.equal(result.decision, 'needs-user-action');
  assert.match(result.note ?? '', /gated|experimental/i);
  assert.equal(result.exitCode, 4);
  assert.deepEqual(deps.calls, []);
});

test('WebAuthn route rejects origin, RP ID, challenge freshness, and credential mismatches', () => {
  const good = {
    origin: 'https://www.npmjs.com',
    rpId: 'www.npmjs.com',
    challenge: 'challenge-001',
    expectedChallenge: 'challenge-001',
    issuedAt: '2026-11-27T17:39:00.000Z',
    credentialId: 'credential-001',
    expectedCredentialId: 'credential-001'
  };
  const mismatches = [
    { ...good, origin: 'https://evil.example' },
    { ...good, rpId: 'evil.example' },
    { ...good, challenge: 'challenge-002' },
    { ...good, issuedAt: '2026-11-20T17:39:00.000Z' },
    { ...good, credentialId: 'credential-002' }
  ];

  for (const webauthn of mismatches) {
    const deps = dependencies();
    const result = routeChallenge(
      routed({ kind: 'webauthn-passkey', webauthn: Object.freeze(webauthn) }),
      policy(),
      deps
    );
    assert.equal(result.decision, 'stop', JSON.stringify(webauthn));
    assert.equal(result.exitCode, 3);
    assert.doesNotMatch(JSON.stringify(result), /challenge-002|credential-002|evil.example/);
    assert.deepEqual(deps.calls, [], JSON.stringify(webauthn));
  }
});

test('WebAuthn route is gated in T-7 and does not perform a ceremony', () => {
  const deps = dependencies();
  const result = routeChallenge(
    routed({
      kind: 'webauthn-passkey',
      webauthn: Object.freeze({
        origin: 'https://www.npmjs.com',
        rpId: 'www.npmjs.com',
        challenge: 'challenge-001',
        expectedChallenge: 'challenge-001',
        issuedAt: '2026-11-27T17:39:00.000Z',
        credentialId: 'credential-001',
        expectedCredentialId: 'credential-001'
      })
    }),
    policy(),
    deps
  );

  assert.equal(result.decision, 'needs-user-action');
  assert.equal(result.provider, 'passkey');
  assert.equal(result.exitCode, 4);
  assert.deepEqual(deps.calls, []);
});

test('Passkey is never substituted for TOTP, recovery-code, or password challenges', () => {
  const substitutePolicy = policy({
    allowPassword: true,
    priority: Object.freeze(['totp', 'password', 'recovery-code'])
  });
  const substituteDeps = {
    ...dependencies(),
    securePrompt: () => 'entry-password',
    preferPasskey: true
  };
  for (const kind of ['totp', 'password', 'recovery-code'] as const) {
    const result = routeChallenge(routed({ kind }), substitutePolicy, substituteDeps);
    assert.equal(result.decision, 'stop', kind);
    assert.equal(result.exitCode, 3, kind);
    assert.match(result.error ?? '', /substitut/i, kind);
  }
});

test('dependency-level Passkey forcing is rejected without invoking a provider', () => {
  const forced = { ...dependencies(), securePrompt: () => 'entry-password', preferPasskey: true };
  for (const kind of ['totp', 'password', 'recovery-code'] as const) {
    const result = routeChallenge(routed({ kind }), policy({ allowPassword: true }), forced);
    assert.equal(result.decision, 'stop', kind);
    assert.equal(result.exitCode, 3, kind);
    assert.match(result.error ?? '', /substitut/i, kind);
    assert.deepEqual(forced.calls, [], kind);
  }
});

test('password routing requires explicit permission, secure prompt, and no secret argv or env', () => {
  const disabled = routeChallenge(routed({ kind: 'password' }), policy(), dependencies());
  assert.equal(disabled.decision, 'stop');
  assert.equal(disabled.exitCode, 3);

  const noPrompt = routeChallenge(routed({ kind: 'password' }), policy({ allowPassword: true }), dependencies());
  assert.equal(noPrompt.decision, 'needs-user-action');
  assert.equal(noPrompt.exitCode, 4);
  assert.match(noPrompt.error ?? '', /secure interactive/i);

  const allowed = routeChallenge(routed({ kind: 'password' }), policy({ allowPassword: true }), {
    ...dependencies(),
    securePrompt: () => 'entry-password'
  });
  assert.equal(allowed.decision, 'password-prompt-required');
  assert.equal(allowed.exitCode, 4);
  assert.doesNotMatch(JSON.stringify(allowed), /entry-password/);

  for (const deps of [
    { ...dependencies(), argv: Object.freeze(['--password', 'placeholder']) },
    { ...dependencies(), env: Object.freeze({ NPM_TOKEN: 'placeholder' }) }
  ]) {
    const result = routeChallenge(routed({ kind: 'password' }), policy({ allowPassword: true }), deps);
    assert.equal(result.decision, 'stop');
    assert.equal(result.exitCode, 3);
    assert.match(result.error ?? '', /\[REDACTED\]/);
    assert.doesNotMatch(JSON.stringify(result), /placeholder/);
  }
});

test('unknown and ambiguous challenges stop without provider selection or writes', () => {
  for (const kind of ['unknown', 'ambiguous', 'none'] as const) {
    const deps = dependencies();
    const result = routeChallenge(routed({ kind }), policy({
      allowManual: true,
      priority: Object.freeze(['manual', 'passkey'])
    }), deps);
    assert.equal(result.provider, undefined, kind);
    assert.equal(result.exitCode, 4, kind);
    assert.ok(result.decision === 'needs-user-action' || result.decision === 'unsupported', kind);
    assert.deepEqual(deps.calls, [], kind);
    assert.equal(result.writes, 0, kind);
  }
});

test('manual provider is explicit-only and never an automatic fallback', () => {
  const deps = dependencies();
  const fallback = routeChallenge(routed({ kind: 'unknown' }), policy({ allowManual: true }), deps);
  assert.equal(fallback.provider, undefined);
  assert.ok(fallback.decision === 'needs-user-action' || fallback.decision === 'unsupported');

  const selected = routeChallenge(routed({ kind: 'manual' }), policy({ allowManual: true }), deps);
  assert.equal(selected.decision, 'manual-selected');
  assert.equal(selected.provider, 'manual');
  assert.equal(selected.exitCode, 4);
  assert.match(selected.note ?? '', /confirmation/i);
  assert.deepEqual(deps.calls, []);
});

test('CI OIDC is allowed only for CI identity flows and cannot replace local Stage actions', () => {
  const ci = routeChallenge(routed({ kind: 'oidc' }), policy({ ciMode: true }), dependencies());
  assert.equal(ci.decision, 'use-ci-oidc');
  assert.equal(ci.provider, 'ci-oidc');
  assert.equal(ci.exitCode, 4);

  const local = routeChallenge(routed({ kind: 'oidc' }), policy({ localStageAction: true }), dependencies());
  assert.equal(local.decision, 'stop');
  assert.equal(local.exitCode, 3);
  assert.match(local.error ?? '', /local/i);

  const plain = routeChallenge(routed({ kind: 'oidc' }), policy(), dependencies());
  assert.equal(plain.decision, 'unsupported');
  assert.equal(plain.exitCode, 4);
});

test('provider priority is configurable within safe bounds', () => {
  const reordered = routeChallenge(
    routed({ kind: 'existing-session' }),
    policy({ priority: Object.freeze(['totp', 'existing-session']) }),
    dependencies()
  );
  assert.equal(reordered.decision, 'reuse-existing-session');

  const unsafe = routeChallenge(
    routed({ kind: 'totp' }),
    policy({
      priority: Object.freeze(['manual', 'totp'])
    }),
    { ...dependencies(), securePrompt: () => 'entry-password' }
  );
  assert.equal(unsafe.decision, 'use-totp');
});

test('provider scope is per-call and disposed without leaking between routes', () => {
  const scopes: Array<{ disposed: boolean; provider: string }> = [];
  const createProviderScope: NonNullable<RouteDependencies['createProviderScope']> = (provider) => {
    const scope = { disposed: false, provider };
    scopes.push(scope);
    return { scope, dispose: () => { scope.disposed = true; } };
  };

  const first = routeChallenge(routed({ kind: 'existing-session' }), policy(), {
    ...dependencies(),
    createProviderScope
  });
  const second = routeChallenge(routed({ kind: 'totp' }), policy(), {
    ...dependencies(),
    securePrompt: () => 'entry-password',
    createProviderScope
  });

  assert.equal(first.ok, true);
  assert.equal(second.ok, false);
  assert.equal(scopes.length, 2);
  assert.equal(scopes[0]?.provider, 'existing-session');
  assert.equal(scopes[1]?.provider, 'totp');
  assert.notEqual(scopes[0], scopes[1]);
  for (const scope of scopes) assert.equal(scope.disposed, true);
});

test('source contains no real auth, browser, registry, filesystem, or write path', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../../src/challenge-router.ts', import.meta.url), 'utf8');
  for (const pattern of [
    /node:child_process/,
    /node:fs/,
    /node:http/,
    /process\.env/,
    /spawn|execFile|fetch|writeFile|appendFile|unlink|mkdir/
  ]) {
    assert.doesNotMatch(source, pattern, String(pattern));
  }
});
