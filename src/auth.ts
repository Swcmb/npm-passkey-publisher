// SPDX-License-Identifier: GPL-3.0-or-later
import {
  classifyChallenge,
  routeChallenge,
  type ChallengeEvidence,
  type ChallengeKind,
  type ChallengeObservation,
  type ProviderPolicy,
  type RouteDecision,
  type RouteDependencies,
  type WebAuthnObservation
} from './challenge-router.js';
import { EXIT_CODES } from './exit-codes.js';
import { redact } from './redact.js';

export type AuthProviderType = 'passkey' | 'totp' | 'session' | 'password' | 'manual' | 'oidc';

export interface AuthProviderEntry {
  readonly type: AuthProviderType;
  readonly challengeKind: ChallengeKind;
  readonly gate: string;
  readonly summary: string;
}

/** Static provider directory: types and gates only, never credential values. */
export const AUTH_PROVIDER_DIRECTORY: readonly AuthProviderEntry[] = Object.freeze([
  Object.freeze({
    type: 'passkey' as const,
    challengeKind: 'webauthn-passkey' as const,
    gate: 'manual-gate',
    summary: 'WebAuthn/Passkey; real npm challenge requires explicit user-started manual gate'
  }),
  Object.freeze({
    type: 'totp' as const,
    challengeKind: 'totp' as const,
    gate: 'interactive-policy',
    summary: 'TOTP; secure interactive entry required'
  }),
  Object.freeze({
    type: 'session' as const,
    challengeKind: 'existing-session' as const,
    gate: 'local-session',
    summary: 'Existing local session reuse'
  }),
  Object.freeze({
    type: 'password' as const,
    challengeKind: 'password' as const,
    gate: 'interactive-policy',
    summary: 'Password; secure interactive entry required'
  }),
  Object.freeze({
    type: 'manual' as const,
    challengeKind: 'manual' as const,
    gate: 'manual-gate',
    summary: 'Manual provider; explicit per-action selection only'
  }),
  Object.freeze({
    type: 'oidc' as const,
    challengeKind: 'oidc' as const,
    gate: 'ci-only',
    summary: 'CI OIDC identity; no local Stage approve/reject substitution'
  })
]);

export interface AuthInventory {
  readonly schemaVersion: 1;
  readonly source: string;
  readonly providers: readonly AuthProviderEntry[];
  readonly realChallengeGate: 'PENDING';
  readonly secretValuesRead: 0;
  readonly remoteCalls: 0;
  readonly childProcesses: 0;
}

export function listAuthProviders(): AuthInventory {
  return Object.freeze({
    schemaVersion: 1 as const,
    source: 'local-provider-directory',
    providers: AUTH_PROVIDER_DIRECTORY,
    realChallengeGate: 'PENDING' as const,
    secretValuesRead: 0 as const,
    remoteCalls: 0 as const,
    childProcesses: 0 as const
  });
}

export function renderAuthInventory(inventory: AuthInventory): string {
  const lines = [
    `AUTH PROVIDER INVENTORY: source=${inventory.source}; providers=${inventory.providers.length}; secretsRead=${inventory.secretValuesRead} remoteCalls=${inventory.remoteCalls} childProcesses=${inventory.childProcesses}`,
    ...inventory.providers.map((entry) => (
      `- ${entry.type}: challenge=${entry.challengeKind}; gate=${entry.gate}; note=${entry.summary}`
    )),
    'realChallengeGate=PENDING: real npm WebAuthn challenge requires explicit user-started manual gate; no ceremony, no network'
  ];
  return `${lines.join('\n')}\n`;
}

export interface AuthRouteOutcome {
  readonly kind: ChallengeKind;
  readonly decision: RouteDecision;
  readonly exitCode: number;
  readonly provider: string;
  readonly writes: 0;
  readonly manualGate: 'PENDING';
  readonly note: string;
}

export const AUTH_SELF_TEST_POLICY: ProviderPolicy = Object.freeze({
  priority: Object.freeze(['existing-session', 'totp', 'webauthn-passkey', 'manual', 'ci-oidc']),
  allowPassword: false,
  allowManual: false,
  ciMode: false,
  localStageAction: false
});

export const AUTH_SELF_TEST_NOW = Date.parse('2026-11-27T17:40:00.000Z');

const SELF_TEST_EVIDENCE: ChallengeEvidence = Object.freeze({
  source: 'local-auth-self-test',
  observedAt: '2026-11-27T17:40:00.000Z',
  signals: Object.freeze(['self-test'])
});

const SELF_TEST_WEBAUTHN: WebAuthnObservation = Object.freeze({
  origin: 'https://www.npmjs.com',
  rpId: 'www.npmjs.com',
  challenge: 'self-test-challenge',
  expectedChallenge: 'self-test-challenge',
  issuedAt: '2026-11-27T17:39:30.000Z',
  credentialId: 'self-test-credential',
  expectedCredentialId: 'self-test-credential'
});

/**
 * Pure in-memory dependencies for the local classifier self-test. No process,
 * credential store, network, or filesystem boundary is reachable from here.
 */
export function createAuthSelfTestDependencies(): RouteDependencies {
  return {
    argv: Object.freeze([]),
    env: Object.freeze({}),
    reuseSession: () => ({ ok: true }),
    readTotp: () => ({ ok: true }),
    securePrompt: () => 'self-test-placeholder',
    createProviderScope: (provider) => {
      const scope = { disposed: false, provider };
      return { scope, dispose: () => { scope.disposed = true; } };
    },
    now: () => AUTH_SELF_TEST_NOW
  };
}

export interface AuthRouteOutcomeInput {
  readonly name: string;
  readonly observation: ChallengeObservation;
  readonly expectedKind: ChallengeKind;
  readonly expectedDecision: RouteDecision;
  readonly expectedExitCode: number;
  readonly expectedProvider: string;
}

export const AUTH_SELF_TEST_CASES: readonly AuthRouteOutcomeInput[] = Object.freeze([
  Object.freeze({
    name: 'session',
    observation: Object.freeze({ kind: 'existing-session', evidence: SELF_TEST_EVIDENCE }),
    expectedKind: 'existing-session',
    expectedDecision: 'reuse-existing-session',
    expectedExitCode: EXIT_CODES.success,
    expectedProvider: 'existing-session'
  }),
  Object.freeze({
    name: 'totp',
    observation: Object.freeze({ kind: 'totp', evidence: SELF_TEST_EVIDENCE }),
    expectedKind: 'totp',
    expectedDecision: 'use-totp',
    expectedExitCode: EXIT_CODES.userActionRequired,
    expectedProvider: 'totp'
  }),
  Object.freeze({
    name: 'webauthn',
    observation: Object.freeze({
      kind: 'webauthn-passkey',
      evidence: SELF_TEST_EVIDENCE,
      webauthn: SELF_TEST_WEBAUTHN
    }),
    expectedKind: 'webauthn-passkey',
    expectedDecision: 'needs-user-action',
    expectedExitCode: EXIT_CODES.userActionRequired,
    expectedProvider: 'passkey'
  }),
  Object.freeze({
    name: 'unknown',
    observation: Object.freeze({ kind: 'unknown', evidence: SELF_TEST_EVIDENCE }),
    expectedKind: 'unknown',
    expectedDecision: 'needs-user-action',
    expectedExitCode: EXIT_CODES.userActionRequired,
    expectedProvider: 'none'
  })
]);

/**
 * Classify and route a constructed observation without selecting a provider on
 * an unknown/ambiguous challenge. The normalized decision is always
 * NEEDS_USER_ACTION for unresolved input, with writes fixed at zero.
 */
export function inspectAuthChallenge(
  observation: ChallengeObservation,
  deps: RouteDependencies = createAuthSelfTestDependencies()
): AuthRouteOutcome {
  const classified = classifyChallenge(observation);
  const routed = routeChallenge(classified, AUTH_SELF_TEST_POLICY, deps);
  const unresolved = classified.kind === 'unknown'
    || classified.kind === 'ambiguous'
    || routed.decision === 'needs-user-action'
    || routed.decision === 'unsupported';
  return Object.freeze({
    kind: classified.kind,
    decision: unresolved ? 'needs-user-action' : routed.decision,
    exitCode: routed.exitCode,
    provider: routed.provider ?? 'none',
    writes: 0 as const,
    manualGate: 'PENDING' as const,
    note: redact(routed.error ?? routed.note ?? classified.note ?? '')
  });
}

export interface AuthSelfTestCheck {
  readonly name: string;
  readonly kind: ChallengeKind;
  readonly decision: RouteDecision;
  readonly exitCode: number;
  readonly provider: string;
  readonly writes: 0;
  readonly manualGate: 'PENDING';
  readonly ok: boolean;
}

export interface AuthSelfTestReport {
  readonly schemaVersion: 1;
  readonly mode: 'local-classifier-only';
  readonly checks: readonly AuthSelfTestCheck[];
  readonly ok: boolean;
  readonly realChallengeGate: 'PENDING';
  readonly secretValuesRead: 0;
  readonly remoteCalls: 0;
  readonly childProcesses: 0;
}

export function runAuthSelfTest(
  deps: RouteDependencies = createAuthSelfTestDependencies()
): AuthSelfTestReport {
  const checks: AuthSelfTestCheck[] = AUTH_SELF_TEST_CASES.map((item) => {
    const outcome = inspectAuthChallenge(item.observation, deps);
    return Object.freeze({
      name: item.name,
      kind: outcome.kind,
      decision: outcome.decision,
      exitCode: outcome.exitCode,
      provider: outcome.provider,
      writes: outcome.writes,
      manualGate: outcome.manualGate,
      ok: outcome.kind === item.expectedKind
        && outcome.decision === item.expectedDecision
        && outcome.exitCode === item.expectedExitCode
        && outcome.provider === item.expectedProvider
    });
  });
  return Object.freeze({
    schemaVersion: 1 as const,
    mode: 'local-classifier-only' as const,
    checks: Object.freeze(checks),
    ok: checks.every((check) => check.ok),
    realChallengeGate: 'PENDING' as const,
    secretValuesRead: 0 as const,
    remoteCalls: 0 as const,
    childProcesses: 0 as const
  });
}

export function renderAuthSelfTest(report: AuthSelfTestReport): string {
  const passed = report.checks.filter((check) => check.ok).length;
  const lines = [
    `AUTH SELF TEST: mode=${report.mode}; checks=${report.checks.length}; pass=${passed}; fail=${report.checks.length - passed}`,
    ...report.checks.map((check) => (
      `- check=${check.name} kind=${check.kind} decision=${check.decision} exit=${check.exitCode} provider=${check.provider} writes=${check.writes} manualGate=${check.manualGate} result=${check.ok ? 'PASS' : 'FAIL'}`
    )),
    'realChallengeGate=PENDING: real npm WebAuthn challenge remains an explicit user-started manual gate; no provider auto-selection, no network',
    `secretsRead=${report.secretValuesRead} remoteCalls=${report.remoteCalls} childProcesses=${report.childProcesses}`
  ];
  return `${lines.join('\n')}\n`;
}
