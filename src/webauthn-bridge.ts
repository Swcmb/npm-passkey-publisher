// SPDX-License-Identifier: GPL-3.0-or-later
import { createHash } from 'node:crypto';
import { EXIT_CODES } from './exit-codes.js';
import { containsSecret, redact } from './redact.js';

export interface WebAuthnFeatureState {
  readonly feature: 'experimental';
  readonly passkeyAutomation: 'disabled';
  readonly realGate: 'PENDING';
}

export const DEFAULT_WEBAUTHN_FEATURE_STATE: WebAuthnFeatureState = Object.freeze({
  feature: 'experimental',
  passkeyAutomation: 'disabled',
  realGate: 'PENDING'
});

export const WEBAUTHN_CONTRACT = Object.freeze({
  origin: 'https://www.npmjs.com',
  // RP ID must be the effective host that registered the credential. A real
  // npm passkey created through the npmjs.com settings page carries
  // `www.npmjs.com` (verified against a live KeePassXC entry), not the
  // registrable domain `npmjs.com`. Using the registrable domain here made
  // every real assertion fail closed with `rp-id-mismatch`.
  rpId: 'www.npmjs.com',
  credentialId: 'credential-001',
  algorithm: 'ES256',
  navigation: 'https://www.npmjs.com/',
  freshnessMs: 10 * 60 * 1000
} as const);

export interface WebAuthnCeremonyRequest {
  origin: string;
  rpId: string;
  challenge: string;
  issuedAt: string;
  credentialId: string;
  algorithm: string;
  navigation: string;
  featureState?: WebAuthnFeatureState;
  config?: unknown;
  manifest?: unknown;
  argv?: readonly string[];
  env?: Readonly<Record<string, string>>;
  gateRecord?: unknown;
  userPresenceRequired?: boolean;
  visibleUiRequired?: boolean;
}

export interface WebAuthnSeenChallenges {
  has(challenge: string): boolean;
  add(challenge: string): void;
}

export interface WebAuthnBrowserProfile {
  headless: boolean;
  isolated: boolean;
}

export interface WebAuthnBrowserContext {
  close(): void;
}

export interface WebAuthnTempStore {
  write(name: string, value: string): void;
  dispose(): void;
}

export interface WebAuthnAssertionIdentity {
  readonly credentialId: string;
  readonly algorithm: string;
}

export interface WebAuthnAssertionResult {
  readonly ok: boolean;
  readonly reason?: string;
}

export interface WebAuthnCeremonyDeps {
  now: () => number;
  seenChallenges?: WebAuthnSeenChallenges;
  profile: WebAuthnBrowserProfile;
  createBrowserContext: (profile: WebAuthnBrowserProfile) => WebAuthnBrowserContext;
  createTempStore: () => WebAuthnTempStore;
  assertIdentity: (identity: WebAuthnAssertionIdentity) => WebAuthnAssertionResult;
}

export type WebAuthnDecision = 'needs-user-action' | 'stop';

export interface WebAuthnCeremonyResult {
  readonly ok: false;
  readonly decision: WebAuthnDecision;
  readonly exitCode: number;
  readonly writes: 0;
  readonly manualGate: 'PENDING';
  readonly verification: 'mock-or-contract-only';
  readonly featureState: WebAuthnFeatureState;
  readonly note?: string;
  readonly error?: string;
}

const REDACTED = '[REDACTED]';
const PRODUCTION_OR_PASSAGE_PATTERN = /(?:enable|enabled|production|passed|verified|complete|true)/i;

function stop(error: string): WebAuthnCeremonyResult {
  return Object.freeze({
    ok: false as const,
    decision: 'stop' as const,
    exitCode: EXIT_CODES.policyBlock,
    writes: 0 as const,
    manualGate: 'PENDING' as const,
    verification: 'mock-or-contract-only' as const,
    featureState: DEFAULT_WEBAUTHN_FEATURE_STATE,
    error: redact(error)
  });
}

function needsUserAction(note: string): WebAuthnCeremonyResult {
  return Object.freeze({
    ok: false as const,
    decision: 'needs-user-action' as const,
    exitCode: EXIT_CODES.userActionRequired,
    writes: 0 as const,
    manualGate: 'PENDING' as const,
    verification: 'mock-or-contract-only' as const,
    featureState: DEFAULT_WEBAUTHN_FEATURE_STATE,
    note: redact(note)
  });
}

function serialized(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

function hasSecret(value: unknown): boolean {
  if (typeof value === 'string') return containsSecret(value);
  return containsSecret(serialized(value));
}

function challengeFingerprint(challenge: string): string {
  return createHash('sha256').update(challenge).digest('hex');
}

function isEnablementAttempt(value: unknown): boolean {
  const text = serialized(value);
  return PRODUCTION_OR_PASSAGE_PATTERN.test(text);
}

function isDefaultFeatureState(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const state = value as Record<string, unknown>;
  const keys = Object.keys(state).sort();
  const expectedKeys = Object.keys(DEFAULT_WEBAUTHN_FEATURE_STATE).sort();
  return keys.length === expectedKeys.length
    && keys.every((key, index) => key === expectedKeys[index])
    && state.feature === DEFAULT_WEBAUTHN_FEATURE_STATE.feature
    && state.passkeyAutomation === DEFAULT_WEBAUTHN_FEATURE_STATE.passkeyAutomation
    && state.realGate === DEFAULT_WEBAUTHN_FEATURE_STATE.realGate
    && !isEnablementAttempt(state);
}

function validateInputs(request: WebAuthnCeremonyRequest, deps: WebAuthnCeremonyDeps): WebAuthnCeremonyResult | undefined {
  const directFields = [
    request.origin,
    request.rpId,
    request.challenge,
    request.issuedAt,
    request.credentialId,
    request.algorithm,
    request.navigation
  ];
  if (directFields.some((field) => typeof field !== 'string' || hasSecret(field))) {
    return stop(`WEBAUTHN REJECTED: secret-bearing or malformed identity field value=${REDACTED} is prohibited before assertion`);
  }
  if (hasSecret({
    config: request.config,
    manifest: request.manifest,
    argv: request.argv,
    env: request.env,
    gateRecord: request.gateRecord
  })) {
    return stop(`WEBAUTHN REJECTED: secret-bearing input value=${REDACTED} is prohibited before assertion`);
  }

  for (const state of [request.featureState]) {
    if (state !== undefined && !isDefaultFeatureState(state)) {
      return stop('WEBAUTHN REJECTED: production enablement is not permitted; feature state is immutable');
    }
  }

  const externalControls = [request.config, request.manifest, request.argv, request.env, request.gateRecord];
  if (externalControls.some((value) => value !== undefined && isEnablementAttempt(value))) {
    return stop('WEBAUTHN REJECTED: config, manifest, argv, env, or gate record is not permitted to enable production automation');
  }
  if (request.gateRecord !== undefined) {
    return stop('WEBAUTHN REJECTED: automated fixtures cannot supply a real gate record');
  }

  if (request.userPresenceRequired === true || request.visibleUiRequired === true) {
    return needsUserAction('WEBAUTHN NEEDS_USER_ACTION: user presence or visible UI is required; no UI was opened');
  }

  if (deps.profile.headless !== true || deps.profile.isolated !== true) {
    return stop('WEBAUTHN REJECTED: browser profile must be headless and isolated');
  }
  return undefined;
}

function validateCeremony(request: WebAuthnCeremonyRequest, deps: WebAuthnCeremonyDeps): WebAuthnCeremonyResult | undefined {
  if (request.origin !== WEBAUTHN_CONTRACT.origin || !request.origin.startsWith('https://')) {
    return stop('WEBAUTHN REJECTED: HTTPS origin mismatch');
  }
  if (request.rpId !== WEBAUTHN_CONTRACT.rpId) {
    return stop('WEBAUTHN REJECTED: RP ID mismatch');
  }
  const issuedAt = Date.parse(request.issuedAt);
  const now = deps.now();
  if (Number.isNaN(issuedAt) || now - issuedAt < 0 || now - issuedAt > WEBAUTHN_CONTRACT.freshnessMs) {
    return stop('WEBAUTHN REJECTED: challenge is stale or not fresh');
  }
  const fingerprint = challengeFingerprint(request.challenge);
  if (request.challenge.trim().length === 0 || deps.seenChallenges?.has(fingerprint)) {
    return stop('WEBAUTHN REJECTED: challenge is empty or already used');
  }
  if (request.credentialId !== WEBAUTHN_CONTRACT.credentialId) {
    return stop('WEBAUTHN REJECTED: credential ID mismatch');
  }
  if (request.algorithm !== WEBAUTHN_CONTRACT.algorithm) {
    return stop('WEBAUTHN REJECTED: unsupported algorithm');
  }
  if (request.navigation !== WEBAUTHN_CONTRACT.navigation) {
    return stop('WEBAUTHN REJECTED: unexpected navigation');
  }
  return undefined;
}

/**
 * Pure, injected WebAuthn feasibility ceremony.
 *
 * No browser launch, network, registry, credential store, visible UI, or filesystem
 * write occurs here. Every side-effect surface is supplied by the caller and is
 * created only after validation. The real npm challenge remains a separate manual gate.
 */
export function runWebAuthnCeremony(
  request: WebAuthnCeremonyRequest,
  deps: WebAuthnCeremonyDeps
): WebAuthnCeremonyResult {
  const inputFailure = validateInputs(request, deps);
  if (inputFailure) return inputFailure;
  const validationFailure = validateCeremony(request, deps);
  if (validationFailure) return validationFailure;

  deps.seenChallenges?.add(challengeFingerprint(request.challenge));
  const context = deps.createBrowserContext(deps.profile);
  let store: WebAuthnTempStore | undefined;
  let result: WebAuthnCeremonyResult | undefined;
  let cleanupError: unknown;
  try {
    store = deps.createTempStore();
    try {
      const assertion: WebAuthnAssertionResult = deps.assertIdentity({
        credentialId: request.credentialId,
        algorithm: request.algorithm
      });
      result = assertion.ok
        ? needsUserAction('WebAuthn mock/contract ceremony passed validation; real npm challenge gate is PENDING')
        : stop(`WEBAUTHN ASSERTION REJECTED: ${assertion.reason ?? 'identity assertion failed'}`);
    } catch (error) {
      result = stop(`WEBAUTHN ASSERTION FAILURE: ${error instanceof Error ? error.message : String(error)}`);
    }
  } finally {
    try {
      context.close();
    } catch (error) {
      cleanupError = error;
    } finally {
      store?.dispose();
    }
  }
  if (cleanupError !== undefined) {
    return stop(`WEBAUTHN CLEANUP FAILURE: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`);
  }
  return result ?? stop('WEBAUTHN CLEANUP FAILURE: ceremony did not produce a result');
}
