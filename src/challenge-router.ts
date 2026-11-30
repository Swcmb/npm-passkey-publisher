// SPDX-License-Identifier: GPL-3.0-or-later
import { EXIT_CODES } from './exit-codes.js';
import { containsSecret, redact } from './redact.js';

export type ChallengeKind =
  | 'none'
  | 'existing-session'
  | 'totp'
  | 'password'
  | 'webauthn-passkey'
  | 'oidc'
  | 'manual'
  | 'unknown'
  | 'ambiguous'
  | 'recovery-code';

export interface ChallengeEvidence {
  source: string;
  observedAt: string;
  signals: readonly string[];
}

export interface WebAuthnObservation {
  origin: string;
  rpId: string;
  challenge: string;
  expectedChallenge?: string;
  issuedAt: string;
  credentialId: string;
  expectedCredentialId?: string;
}

export interface ChallengeObservation {
  kind: string;
  evidence?: ChallengeEvidence;
  signals?: readonly string[];
  webauthn?: WebAuthnObservation;
}

export interface ClassifiedChallenge {
  kind: ChallengeKind;
  evidence: ChallengeEvidence;
  webauthn?: WebAuthnObservation;
  note?: string;
  isSupported?: boolean;
}

export interface ProviderPolicy {
  priority: readonly string[];
  allowPassword: boolean;
  allowManual: boolean;
  ciMode: boolean;
  localStageAction: boolean;
}

export interface ProviderScope {
  disposed: boolean;
  provider: string;
}

export interface ScopedProvider {
  scope: ProviderScope;
  dispose: () => void;
}

export interface RouteDependencies {
  reuseSession?: () => { ok: boolean; reason?: string };
  readTotp?: () => { ok: boolean; reason?: string };
  securePrompt?: () => string | undefined;
  createProviderScope?: (provider: string) => ScopedProvider;
  argv?: readonly string[];
  env?: Readonly<Record<string, string>>;
  webauthn?: WebAuthnObservation;
  now?: () => number;
}

export type RouteDecision =
  | 'reuse-existing-session'
  | 'use-totp'
  | 'password-prompt-required'
  | 'manual-selected'
  | 'use-ci-oidc'
  | 'needs-user-action'
  | 'unsupported'
  | 'stop';

export interface RouteResult {
  ok: boolean;
  decision: RouteDecision;
  provider?: string;
  exitCode: number;
  error?: string;
  note?: string;
  writes: 0;
  manualGate: 'PENDING';
  providerScope: ProviderScope;
}

export type RoutedChallenge = ClassifiedChallenge;

const KIND_ALIASES: Readonly<Record<string, ChallengeKind>> = Object.freeze({
  'none': 'none',
  'existing-session': 'existing-session',
  'native-session': 'existing-session',
  'totp': 'totp',
  'otp': 'totp',
  'password': 'password',
  'recovery-code': 'recovery-code',
  'webauthn-passkey': 'webauthn-passkey',
  'webauthn': 'webauthn-passkey',
  'passkey': 'webauthn-passkey',
  'oidc': 'oidc',
  'manual': 'manual',
  'unknown': 'unknown',
  'ambiguous': 'ambiguous'
});

const ALLOWED_KINDS = new Set<ChallengeKind>(Object.values(KIND_ALIASES));

const CHALLENGE_TO_PROVIDER: Readonly<Record<ChallengeKind, string>> = Object.freeze({
  'none': 'none',
  'existing-session': 'existing-session',
  'totp': 'totp',
  'password': 'password',
  'recovery-code': 'password',
  'webauthn-passkey': 'passkey',
  'oidc': 'ci-oidc',
  'manual': 'manual',
  'unknown': 'none',
  'ambiguous': 'none'
});

const SAFE_PROVIDER_PRIORITY = new Set([
  'existing-session',
  'totp',
  'password',
  'webauthn-passkey',
  'passkey',
  'manual',
  'ci-oidc'
]);

const SECRET_ENV_PATTERN = /(?:PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|OTP|CREDENTIAL|AUTH|API[-_]?KEY|BEARER|COOKIE|ASSERTION|PRIVATE[-_]?KEY|NPM_CONFIG)/i;

const SECRET_FLAG_PATTERN = /^(?:password|password-file|passwd|pw|passphrase|secret|token|otp|credential|auth(?:|-type|-token)|api[-_]?key|bearer|cookie|userconfig|proxy|registry|cache|ca|cert|key|https-key|sso|scope)$/i;

// Contract-only WebAuthn expectations; real origin/RP ID/freshness validation is a T-8 manual gate.
const WEBAUTHN_EXPECTED = Object.freeze({
  origin: 'https://www.npmjs.com',
  // Effective host, matching a real npm-issued passkey (see WEBAUTHN_CONTRACT).
  rpId: 'www.npmjs.com',
  observedAt: '2026-11-27T17:40:00.000Z',
  freshnessMs: 10 * 60 * 1000
});

function defaultEvidence(): ChallengeEvidence {
  return Object.freeze({
    source: 'unspecified',
    observedAt: '1970-01-01T00:00:00.000Z',
    signals: Object.freeze([])
  });
}

function validEvidence(evidence: ChallengeEvidence | undefined): evidence is ChallengeEvidence {
  return evidence !== undefined
    && typeof evidence.source === 'string'
    && evidence.source.trim().length > 0
    && typeof evidence.observedAt === 'string'
    && !Number.isNaN(Date.parse(evidence.observedAt))
    && Array.isArray(evidence.signals)
    && evidence.signals.every((signal) => typeof signal === 'string');
}

function hasConflictingSignals(signals: readonly string[]): boolean {
  const categories = signals
    .map((signal) => KIND_ALIASES[signal.trim().toLowerCase()])
    .filter((kind): kind is ChallengeKind => kind !== undefined);
  return new Set(categories).size > 1;
}

export function classifyChallenge(observed: ChallengeObservation): ClassifiedChallenge {
  if (observed === null || typeof observed !== 'object') {
    return Object.freeze({
      kind: 'ambiguous',
      evidence: defaultEvidence(),
      note: 'CHALLENGE AMBIGUOUS: observed challenge cannot be classified safely'
    });
  }
  const raw = typeof observed.kind === 'string' ? observed.kind.trim().toLowerCase() : '';
  const alias = KIND_ALIASES[raw];
  const malformed = alias === undefined
    || !ALLOWED_KINDS.has(alias)
    || !validEvidence(observed.evidence)
    || hasConflictingSignals([
      ...(observed.evidence?.signals ?? []),
      ...(observed.signals ?? [])
    ]);
  if (malformed) {
    const evidence = validEvidence(observed.evidence) ? observed.evidence : defaultEvidence();
    return Object.freeze({
      kind: 'ambiguous',
      evidence,
      note: 'CHALLENGE AMBIGUOUS: observed challenge cannot be classified safely'
    });
  }

  const evidence = validEvidence(observed.evidence) ? observed.evidence : defaultEvidence();
  return Object.freeze({
    kind: alias,
    evidence,
    ...(observed.webauthn === undefined ? {} : { webauthn: observed.webauthn }),
    ...(raw === alias ? {} : { note: `CHALLENGE ALIAS: ${raw} maps to ${alias}` })
  });
}

function secretInputFailure(deps: RouteDependencies, providerScope: ProviderScope): RouteResult | undefined {
  const argv = deps.argv ?? [];
  const env = deps.env ?? {};
  const secretArg = argv.find((arg) => (
    containsSecret(arg)
    || SECRET_FLAG_PATTERN.test(arg.replace(/^-{1,2}/, '').split('=', 1)[0]?.toLowerCase() ?? '')
  ));
  if (secretArg !== undefined) {
    return stop(
      'NPM ROUTE REJECTED: secret-bearing argv value=[REDACTED] is prohibited before provider action',
      providerScope
    );
  }
  const secretEnv = Object.entries(env).find(([name, value]) => SECRET_ENV_PATTERN.test(name) || containsSecret(value));
  if (secretEnv !== undefined) {
    return stop(
      'NPM ROUTE REJECTED: secret-bearing environment value=[REDACTED] is prohibited before provider action',
      providerScope
    );
  }
  return undefined;
}

function needsUserAction(error: string, providerScope: ProviderScope): RouteResult {
  return Object.freeze({
    ok: false,
    decision: 'needs-user-action',
    exitCode: EXIT_CODES.userActionRequired,
    error: redact(error),
    writes: 0,
    manualGate: 'PENDING',
    providerScope
  });
}

function stop(error: string, providerScope: ProviderScope, exitCode = EXIT_CODES.policyBlock): RouteResult {
  return Object.freeze({
    ok: false,
    decision: 'stop',
    exitCode,
    error: redact(error),
    writes: 0,
    manualGate: 'PENDING',
    providerScope
  });
}

function safeScope(provider: string, deps: RouteDependencies): ScopedProvider {
  return deps.createProviderScope?.(provider) ?? {
    scope: { disposed: false, provider },
    dispose: () => undefined
  };
}

function webauthnValid(webauthn: WebAuthnObservation | undefined, now: number): boolean {
  if (webauthn === undefined) return false;
  const issued = Date.parse(webauthn.issuedAt);
  if (Number.isNaN(issued)) return false;
  if (webauthn.origin !== WEBAUTHN_EXPECTED.origin) return false;
  if (webauthn.rpId !== WEBAUTHN_EXPECTED.rpId) return false;
  if (webauthn.challenge.trim().length === 0 || webauthn.credentialId.trim().length === 0) return false;
  if (webauthn.expectedChallenge !== undefined && webauthn.expectedChallenge !== webauthn.challenge) return false;
  if (webauthn.expectedCredentialId !== undefined && webauthn.expectedCredentialId !== webauthn.credentialId) return false;
  return now - issued >= 0 && now - issued <= WEBAUTHN_EXPECTED.freshnessMs;
}

function providerAllowed(provider: string, policy: ProviderPolicy): boolean {
  const normalized = policy.priority
    .map((value) => KIND_ALIASES[value.toLowerCase()] ?? value.toLowerCase())
    .filter((value) => SAFE_PROVIDER_PRIORITY.has(value));
  if (!normalized.includes(provider)) return false;
  if (provider === 'password' && !policy.allowPassword) return false;
  if (provider === 'manual' && !policy.allowManual) return false;
  if (provider === 'ci-oidc' && !policy.ciMode) return false;
  return true;
}

export function routeChallenge(
  challenge: ClassifiedChallenge,
  policy: ProviderPolicy,
  deps: RouteDependencies
): RouteResult {
  const provider = CHALLENGE_TO_PROVIDER[challenge.kind];
  const scoped = safeScope(provider === 'none' ? 'none' : provider, deps);
  try {
    const secretFailure = secretInputFailure(deps, scoped.scope);
    if (secretFailure) return secretFailure;

    if (challenge.kind === 'unknown' || challenge.kind === 'ambiguous') {
      return Object.freeze({
        ok: false,
        decision: challenge.kind === 'unknown' ? 'unsupported' : 'needs-user-action',
        exitCode: EXIT_CODES.userActionRequired,
        error: `NPM ROUTE ${challenge.kind.toUpperCase()}: no provider selected; explicit user action is required`,
        writes: 0,
        manualGate: 'PENDING',
        providerScope: scoped.scope
      });
    }

    const normalizedPriority = policy.priority.map((value) => KIND_ALIASES[value.toLowerCase()] ?? value.toLowerCase());
    if ('preferPasskey' in deps) {
      return stop('NPM ROUTE REJECTED: dependency-level Passkey forcing is not permitted; Passkey must not substitute for password, recovery-code, TOTP, or arbitrary challenges', scoped.scope);
    }
    const passkeyPermitted = normalizedPriority.includes('webauthn-passkey');

    if (challenge.kind === 'webauthn-passkey') {
      if (!passkeyPermitted) {
        return stop('NPM ROUTE REJECTED: Passkey provider is not permitted by policy', scoped.scope);
      }
      const now = deps.now?.() ?? Date.parse(WEBAUTHN_EXPECTED.observedAt);
      if (!webauthnValid(challenge.webauthn ?? deps.webauthn, now)) {
        return stop('NPM ROUTE REJECTED: WebAuthn challenge failed origin, RP ID, freshness, or credential validation', scoped.scope);
      }
      return Object.freeze({
        ok: false,
        decision: 'needs-user-action',
        provider: 'passkey',
        exitCode: EXIT_CODES.userActionRequired,
        note: 'WebAuthn/Passkey route is gated and experimental in T-7; no ceremony or assertion is supplied.',
        writes: 0,
        manualGate: 'PENDING',
        providerScope: scoped.scope
      });
    }

    if (challenge.kind === 'existing-session') {
      const reuse = deps.reuseSession?.() ?? { ok: false };
      if (!reuse.ok) {
        return Object.freeze({
          ok: false,
          decision: 'needs-user-action',
          exitCode: EXIT_CODES.userActionRequired,
          error: redact(reuse.reason ?? 'existing session is not valid'),
          writes: 0,
          manualGate: 'PENDING',
          providerScope: scoped.scope
        });
      }
      return Object.freeze({
        ok: true,
        decision: 'reuse-existing-session',
        provider: 'existing-session',
        exitCode: EXIT_CODES.success,
        writes: 0,
        manualGate: 'PENDING',
        providerScope: scoped.scope
      });
    }

    if (challenge.kind === 'totp') {
      if (!providerAllowed('totp', policy)) {
        return stop('NPM ROUTE REJECTED: TOTP provider is not permitted by policy', scoped.scope);
      }
      if (deps.securePrompt === undefined) {
        return needsUserAction('NPM ROUTE NEEDS_USER_ACTION: a secure interactive prompt is required before TOTP provider action', scoped.scope);
      }
      // T-7 prompt is capability-only; real secret consumption belongs to a later provider task.
      const prompted = deps.securePrompt();
      const secret = { value: prompted ?? '' };
      if (secret.value.trim().length === 0) {
        secret.value = '';
        return needsUserAction('NPM ROUTE NEEDS_USER_ACTION: secure prompt did not capture a TOTP secret', scoped.scope);
      }
      let totp: { ok: boolean; reason?: string };
      try {
        secret.value = '';
        totp = deps.readTotp?.() ?? { ok: false };
      } finally {
        secret.value = '';
      }
      if (!totp.ok) {
        return Object.freeze({
          ok: false,
          decision: 'needs-user-action',
          exitCode: EXIT_CODES.userActionRequired,
          error: redact(totp.reason ?? 'TOTP entry is not available'),
          writes: 0,
          manualGate: 'PENDING',
          providerScope: scoped.scope
        });
      }
      return Object.freeze({
        ok: false,
        decision: 'use-totp',
        provider: 'totp',
        exitCode: EXIT_CODES.userActionRequired,
        note: 'Mock-or-contract-only TOTP route; NEEDS_USER_ACTION until the real interactive ceremony is gated.',
        writes: 0,
        manualGate: 'PENDING',
        providerScope: scoped.scope
      });
    }

    if (challenge.kind === 'password') {
      if (!providerAllowed('password', policy)) {
        return stop('NPM ROUTE REJECTED: password provider is not permitted by policy', scoped.scope);
      }
      if (deps.securePrompt === undefined) {
        return needsUserAction('NPM ROUTE NEEDS_USER_ACTION: a secure interactive prompt is required before password provider action', scoped.scope);
      }
      return Object.freeze({
        ok: false,
        decision: 'password-prompt-required',
        provider: 'password',
        exitCode: EXIT_CODES.userActionRequired,
        note: 'Password route requires the documented secure interactive prompt; no secret was captured in the result.',
        writes: 0,
        manualGate: 'PENDING',
        providerScope: scoped.scope
      });
    }

    if (challenge.kind === 'manual') {
      if (!providerAllowed('manual', policy)) {
        return stop('NPM ROUTE REJECTED: Manual provider requires explicit selection by policy', scoped.scope);
      }
      return Object.freeze({
        ok: false,
        decision: 'manual-selected',
        provider: 'manual',
        exitCode: EXIT_CODES.userActionRequired,
        note: 'Manual provider requires explicit per-action confirmation; no secret injection or automatic fallback.',
        writes: 0,
        manualGate: 'PENDING',
        providerScope: scoped.scope
      });
    }

    if (challenge.kind === 'oidc') {
      if (policy.localStageAction) {
        return stop('NPM ROUTE REJECTED: CI OIDC cannot replace a local interactive Stage approve/reject action', scoped.scope);
      }
      if (!providerAllowed('ci-oidc', policy)) {
        return Object.freeze({
          ok: false,
          decision: 'unsupported',
          exitCode: EXIT_CODES.userActionRequired,
          error: 'NPM ROUTE UNSUPPORTED: CI OIDC is limited to CI identity flows',
          writes: 0,
          manualGate: 'PENDING',
          providerScope: scoped.scope
        });
      }
      return Object.freeze({
        ok: false,
        decision: 'use-ci-oidc',
        provider: 'ci-oidc',
        exitCode: EXIT_CODES.userActionRequired,
        note: 'CI OIDC identity route only; no local Stage approve/reject substitution.',
        writes: 0,
        manualGate: 'PENDING',
        providerScope: scoped.scope
      });
    }

    return Object.freeze({
      ok: false,
      decision: challenge.kind === 'none' ? 'needs-user-action' : 'unsupported',
      exitCode: EXIT_CODES.userActionRequired,
      error: `NPM ROUTE ${challenge.kind.toUpperCase()}: no provider selected; explicit user action is required`,
      writes: 0,
      manualGate: 'PENDING',
      providerScope: scoped.scope
    });
  } finally {
    scoped.dispose();
  }
}
