// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * WebAuthn headless PoC (Task 8) — injectable launcher/challenge/credential
 * boundary for npm's Web OTP flow. Contract-only: no real browser, network,
 * registry, npm process, or KeePassXC passkey is touched here. npm keeps its
 * own doneUrl polling, retry and validation (see spec §2 F3/F4/F5).
 */
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import {
  DEFAULT_WEBAUTHN_FEATURE_STATE,
  WEBAUTHN_CONTRACT,
  type WebAuthnFeatureState,
  type WebAuthnSeenChallenges
} from './webauthn-bridge.js';
import { EXIT_CODES } from './exit-codes.js';

// ---------------------------------------------------------------------------
// 4.1 Launcher invocation parsing
// ---------------------------------------------------------------------------

export interface LauncherInvocation {
  /** argv of a Node launcher: [node, script, url, ...]. Minimum 3 tokens. */
  readonly argv: readonly string[];
}

export type LauncherRejectReason =
  | 'too-few-argv' | 'invalid-url' | 'non-https' | 'origin-not-allowed'
  | 'userinfo-forbidden';

export type ParsedLauncherUrl =
  | { readonly ok: true; readonly url: string; readonly origin: string }
  | { readonly ok: false; readonly reason: LauncherRejectReason };

export const NPM_LAUNCHER_ALLOWED_ORIGINS: ReadonlySet<string> = Object.freeze(new Set([
  'https://www.npmjs.com',
  'https://registry.npmjs.org'
]));

export function parseLauncherInvocation(
  invocation: LauncherInvocation,
  allowedOrigins: ReadonlySet<string> = NPM_LAUNCHER_ALLOWED_ORIGINS
): ParsedLauncherUrl {
  const argv = invocation.argv;
  if (argv.length < 3) return Object.freeze({ ok: false as const, reason: 'too-few-argv' as const });
  const raw = argv[argv.length - 1]!;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return Object.freeze({ ok: false as const, reason: 'invalid-url' as const });
  }
  if (url.protocol !== 'https:') {
    return Object.freeze({ ok: false as const, reason: 'non-https' as const });
  }
  if (url.username.length > 0 || url.password.length > 0) {
    return Object.freeze({ ok: false as const, reason: 'userinfo-forbidden' as const });
  }
  if (!allowedOrigins.has(url.origin)) {
    return Object.freeze({ ok: false as const, reason: 'origin-not-allowed' as const });
  }
  return Object.freeze({ ok: true as const, url: raw, origin: url.origin });
}

// ---------------------------------------------------------------------------
// 4.2 Web OTP challenge observation
// ---------------------------------------------------------------------------

export interface WebOtpChallenge {
  readonly authUrl: string;
  readonly doneUrl: string;
}

export type ChallengeRejectReason =
  | 'invalid-auth-url' | 'invalid-done-url' | 'non-https' | 'origin-not-allowed'
  | 'urls-not-distinct';

export type ChallengeObservation =
  | { readonly ok: true; readonly authUrl: string; readonly doneUrl: string }
  | { readonly ok: false; readonly reason: ChallengeRejectReason };

function normalized(url: URL): string {
  return `${url.origin}${url.pathname.replace(/\/$/, '')}`;
}

/**
 * Observe (validate only) an npm EOTP { authUrl, doneUrl } pair. Per F4/F5
 * npm's webAuthOpener polls doneUrl and retries the original command with the
 * returned token; this function only validates the pair and never polls.
 */
export function observeWebOtpChallenge(
  challenge: WebOtpChallenge,
  allowedOrigins: ReadonlySet<string> = NPM_LAUNCHER_ALLOWED_ORIGINS
): ChallengeObservation {
  let auth: URL;
  let done: URL;
  try {
    auth = new URL(challenge.authUrl);
  } catch {
    return Object.freeze({ ok: false as const, reason: 'invalid-auth-url' as const });
  }
  try {
    done = new URL(challenge.doneUrl);
  } catch {
    return Object.freeze({ ok: false as const, reason: 'invalid-done-url' as const });
  }
  if (auth.protocol !== 'https:' || done.protocol !== 'https:') {
    return Object.freeze({ ok: false as const, reason: 'non-https' as const });
  }
  if (!allowedOrigins.has(auth.origin) || !allowedOrigins.has(done.origin)) {
    return Object.freeze({ ok: false as const, reason: 'origin-not-allowed' as const });
  }
  if (normalized(auth) === normalized(done)) {
    return Object.freeze({ ok: false as const, reason: 'urls-not-distinct' as const });
  }
  return Object.freeze({
    ok: true as const,
    authUrl: challenge.authUrl,
    doneUrl: challenge.doneUrl
  });
}

// ---------------------------------------------------------------------------
// 4.3 Passkey credential in-memory adapter
// ---------------------------------------------------------------------------

export interface KeePassPasskeyFields {
  readonly rpId: string;
  readonly credentialId: string;
  readonly privateKeyPem: string;
  readonly publicKeyPem?: string;
  readonly userHandle?: string;
  readonly signCount?: number;
}

export interface PlaywrightCredentialSeed {
  readonly rpId: string;
  readonly id: string;
  readonly privateKey: string;
  readonly publicKey: string;
  readonly userHandle: string;
  readonly signCount: number;
}

export type CredentialAdaptRejectReason =
  | 'empty-credential-id' | 'malformed-base64url' | 'malformed-pem'
  | 'unsupported-key-format' | 'rp-id-mismatch' | 'public-key-derivation-failed';

export type CredentialAdaptResult =
  | { readonly ok: true; readonly seed: PlaywrightCredentialSeed }
  | { readonly ok: false; readonly reason: CredentialAdaptRejectReason };

const PEM_BLOCK = /-----BEGIN ([A-Z ]+)-----([\s\S]*?)-----END \1-----/;

function stripPemToDer(pem: string, expectedLabels: readonly string[]): Buffer | undefined {
  const match = PEM_BLOCK.exec(pem);
  if (!match) return undefined;
  if (!expectedLabels.includes(match[1]!)) return undefined;
  const body = match[2]!.replace(/\s+/g, '');
  if (body.length === 0) return undefined;
  try {
    const der = Buffer.from(body, 'base64');
    return der.length > 0 ? der : undefined;
  } catch {
    return undefined;
  }
}

function isBase64Url(value: string): boolean {
  return value.length > 0 && /^[A-Za-z0-9_-]+$/.test(value);
}

export function adaptPasskeyCredential(fields: KeePassPasskeyFields): CredentialAdaptResult {
  if (fields.rpId !== WEBAUTHN_CONTRACT.rpId) {
    return Object.freeze({ ok: false as const, reason: 'rp-id-mismatch' as const });
  }
  if (!isBase64Url(fields.credentialId)) {
    return Object.freeze({
      ok: false as const,
      reason: fields.credentialId.length === 0
        ? 'empty-credential-id' as const
        : 'malformed-base64url' as const
    });
  }
  const userHandle = fields.userHandle ?? '';
  if (userHandle.length > 0 && !isBase64Url(userHandle)) {
    return Object.freeze({ ok: false as const, reason: 'malformed-base64url' as const });
  }

  // Private key: accept PKCS#8 ("PRIVATE KEY") directly; convert SEC1
  // ("EC PRIVATE KEY") to PKCS#8 DER via node:crypto (contract-only assumption).
  let privateDer: Buffer | undefined;
  const pkcs8Match = PEM_BLOCK.exec(fields.privateKeyPem);
  const label = pkcs8Match?.[1] ?? '';
  if (label === 'PRIVATE KEY') {
    const parsed = stripPemToDer(fields.privateKeyPem, ['PRIVATE KEY']);
    // A base64-decodable body is not necessarily a key: parse it before it can
    // become a seed. Invalid DER falls through to `unsupported-key-format`.
    if (parsed) {
      try {
        createPrivateKey({ key: parsed, format: 'der', type: 'pkcs8' });
        privateDer = parsed;
      } catch {
        privateDer = undefined;
      }
    }
  } else if (label === 'EC PRIVATE KEY') {
    const sec1Der = stripPemToDer(fields.privateKeyPem, ['EC PRIVATE KEY']);
    if (sec1Der) {
      try {
        privateDer = createPrivateKey({ key: sec1Der, format: 'der', type: 'sec1' })
          .export({ type: 'pkcs8', format: 'der' });
      } catch {
        privateDer = undefined;
      }
    }
  } else {
    return Object.freeze({ ok: false as const, reason: 'malformed-pem' as const });
  }
  if (!privateDer) {
    return Object.freeze({ ok: false as const, reason: 'unsupported-key-format' as const });
  }

  // Public key: use supplied SPKI PEM, or derive from the private key.
  let publicDer: Buffer | undefined;
  if (fields.publicKeyPem !== undefined && fields.publicKeyPem.length > 0) {
    const parsed = stripPemToDer(fields.publicKeyPem, ['PUBLIC KEY']);
    // Validate supplied SPKI too. Otherwise a garbage "PUBLIC KEY" body would
    // be base64url-encoded into a seed that only fails later at browser seeding.
    if (parsed) {
      try {
        createPublicKey({ key: parsed, format: 'der', type: 'spki' });
        publicDer = parsed;
      } catch {
        // Leave undefined so the public-key-derivation-failed guard below fires.
      }
    }
  } else {
    try {
      publicDer = createPublicKey(createPrivateKey({ key: privateDer, format: 'der', type: 'pkcs8' }))
        .export({ type: 'spki', format: 'der' });
    } catch {
      publicDer = undefined;
    }
  }
  if (!publicDer) {
    return Object.freeze({ ok: false as const, reason: 'public-key-derivation-failed' as const });
  }

  const seed: PlaywrightCredentialSeed = Object.freeze({
    rpId: fields.rpId,
    id: fields.credentialId,
    privateKey: privateDer.toString('base64url'),
    publicKey: publicDer.toString('base64url'),
    userHandle,
    signCount: fields.signCount ?? 0
  });
  return Object.freeze({ ok: true as const, seed });
}

// ---------------------------------------------------------------------------
// 4.4 Headless browser + manual gate (injected)
// ---------------------------------------------------------------------------

export interface HeadlessBrowserProfile {
  readonly headless: true;
  readonly isolated: true;
}

export interface HeadlessBrowserSession {
  seedCredential(rpId: string, seed: PlaywrightCredentialSeed): Promise<void>;
  installAuthenticator(): Promise<void>;
  navigate(url: string): Promise<void>;
  close(): Promise<void>;
}

export interface HeadlessBrowserFactory {
  create(profile: HeadlessBrowserProfile): HeadlessBrowserSession;
}

export interface ManualConfirmRequest {
  readonly origin: string;
  readonly rpId: string;
  readonly credentialId: string;
  readonly authUrl: string;
}

export interface ManualConfirmGate {
  confirm(request: ManualConfirmRequest, signal?: AbortSignal): Promise<boolean>;
}

// ---------------------------------------------------------------------------
// 4.5 Ceremony runner
// ---------------------------------------------------------------------------

export interface HeadlessCeremonyRequest {
  readonly challenge: WebOtpChallenge;
  readonly credential: KeePassPasskeyFields;
  readonly issuedAt: string;
  readonly featureState?: WebAuthnFeatureState;
}

export interface HeadlessCeremonyDeps {
  readonly now: () => number;
  readonly browserFactory: HeadlessBrowserFactory;
  readonly manualConfirm: ManualConfirmGate;
  readonly seenChallenges: WebAuthnSeenChallenges;
  readonly allowedOrigins?: ReadonlySet<string>;
  readonly confirmTimeoutMs?: number;
}

export interface HeadlessCeremonyResult {
  readonly ok: boolean;
  readonly decision: 'stop' | 'needs-user-action' | 'contract-passed';
  readonly exitCode: number;
  readonly writes: 0;
  readonly manualGate: 'PENDING';
  readonly verification: 'mock-or-contract-only';
  readonly featureState: WebAuthnFeatureState;
  readonly gateEvaluated: boolean;
  readonly note?: string;
  readonly error?: string;
}

const ENABLEMENT_PATTERN = /(?:enable|enabled|production|passed|verified|complete|true)/i;

/**
 * Fail-closed serialization. An object whose `toJSON` throws (or that is cyclic)
 * cannot be proven free of enablement markers, so it is rejected rather than
 * allowed to throw out of the runner. Mirrors `webauthn-bridge.ts` `serialized()`.
 */
function safeSerialize(state: WebAuthnFeatureState): string | undefined {
  try {
    return JSON.stringify(state);
  } catch {
    return undefined;
  }
}

function isDefaultFeatureState(state: WebAuthnFeatureState): boolean {
  const keys = Object.keys(state).sort();
  const expectedKeys = Object.keys(DEFAULT_WEBAUTHN_FEATURE_STATE).sort();
  if (keys.length !== expectedKeys.length || keys.some((key, i) => key !== expectedKeys[i])) {
    return false;
  }
  const serialized = safeSerialize(state);
  if (serialized === undefined) return false;
  return state.feature === DEFAULT_WEBAUTHN_FEATURE_STATE.feature
    && state.passkeyAutomation === DEFAULT_WEBAUTHN_FEATURE_STATE.passkeyAutomation
    && state.realGate === DEFAULT_WEBAUTHN_FEATURE_STATE.realGate
    && !ENABLEMENT_PATTERN.test(serialized);
}

function stop(state: WebAuthnFeatureState, error: string, gateEvaluated = false): HeadlessCeremonyResult {
  return Object.freeze({
    ok: false as const,
    decision: 'stop' as const,
    exitCode: EXIT_CODES.policyBlock,
    writes: 0 as const,
    manualGate: 'PENDING' as const,
    verification: 'mock-or-contract-only' as const,
    featureState: state,
    gateEvaluated,
    error
  });
}

function needsUserAction(state: WebAuthnFeatureState, note: string, gateEvaluated: boolean): HeadlessCeremonyResult {
  return Object.freeze({
    ok: false as const,
    decision: 'needs-user-action' as const,
    exitCode: EXIT_CODES.userActionRequired,
    writes: 0 as const,
    manualGate: 'PENDING' as const,
    verification: 'mock-or-contract-only' as const,
    featureState: state,
    gateEvaluated,
    note
  });
}

function passed(state: WebAuthnFeatureState): HeadlessCeremonyResult {
  return Object.freeze({
    ok: true as const,
    decision: 'contract-passed' as const,
    exitCode: EXIT_CODES.success,
    writes: 0 as const,
    manualGate: 'PENDING' as const,
    verification: 'mock-or-contract-only' as const,
    featureState: state,
    gateEvaluated: true,
    note: 'WebAuthn mock/contract ceremony passed; real npm challenge gate is PENDING'
  });
}

export async function runHeadlessCeremony(
  request: HeadlessCeremonyRequest,
  deps: HeadlessCeremonyDeps
): Promise<HeadlessCeremonyResult> {
  const state = request.featureState ?? DEFAULT_WEBAUTHN_FEATURE_STATE;
  if (!isDefaultFeatureState(state)) {
    return stop(state, 'WEBAUTHN POC REJECTED: production enablement is not permitted');
  }

  const observed = observeWebOtpChallenge(request.challenge, deps.allowedOrigins);
  if (!observed.ok) return stop(state, `WEBAUTHN POC REJECTED: challenge ${observed.reason}`);

  // rpId suffix relation is enforced ONLY on authUrl: its origin must be the
  // npmjs.com web origin. doneUrl is validated by the allowlist only (F6 may
  // rewrite it to registry.npmjs.org, whose registrable domain is npmjs.org).
  if (new URL(observed.authUrl).origin !== WEBAUTHN_CONTRACT.origin) {
    return stop(state, 'WEBAUTHN POC REJECTED: authUrl origin does not match rpId');
  }

  const issuedAt = Date.parse(request.issuedAt);
  const now = deps.now();
  if (Number.isNaN(issuedAt) || now - issuedAt < 0 || now - issuedAt > WEBAUTHN_CONTRACT.freshnessMs) {
    return stop(state, 'WEBAUTHN POC REJECTED: challenge is stale, future-dated, or malformed');
  }

  const fingerprint = createHash('sha256')
    .update(observed.authUrl + '|' + observed.doneUrl)
    .digest('hex');
  if (deps.seenChallenges.has(fingerprint)) {
    return stop(state, 'WEBAUTHN POC REJECTED: challenge already used');
  }
  // Atomic add BEFORE the first await: closes the TOCTOU window for concurrent calls.
  try {
    deps.seenChallenges.add(fingerprint);
  } catch {
    return stop(state, 'WEBAUTHN POC REJECTED: replay guard failed');
  }

  const adapted = adaptPasskeyCredential(request.credential);
  if (!adapted.ok) return stop(state, `WEBAUTHN POC REJECTED: credential ${adapted.reason}`);

  const controller = new AbortController();
  const timeoutMs = deps.confirmTimeoutMs ?? 30_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let gateOk = false;
  try {
    gateOk = await Promise.race([
      deps.manualConfirm.confirm({
        origin: new URL(observed.authUrl).origin,
        rpId: request.credential.rpId,
        credentialId: request.credential.credentialId,
        authUrl: observed.authUrl
      }, controller.signal),
      new Promise<boolean>((resolve) => {
        controller.signal.addEventListener('abort', () => resolve(false), { once: true });
      })
    ]);
  } catch {
    gateOk = false;
  } finally {
    clearTimeout(timer);
  }
  if (!gateOk) {
    return needsUserAction(state, 'WEBAUTHN POC NEEDS_USER_ACTION: manual confirmation not granted', true);
  }

  let session: HeadlessBrowserSession | undefined;
  let primary: HeadlessCeremonyResult | undefined;
  let cleanupFailed = false;
  try {
    session = deps.browserFactory.create({ headless: true, isolated: true });
    await session.seedCredential(request.credential.rpId, adapted.seed);
    await session.installAuthenticator();
    await session.navigate(observed.authUrl);
    primary = passed(state);
  } catch {
    // Fixed reason only (F14): an injected browser may throw a message that
    // contains a URL, PEM, credentialId, userHandle or a token query value.
    // Echoing it would violate the §5.3 "no secret in result/log" invariant.
    // The gate was already evaluated at this point.
    primary = stop(state, 'WEBAUTHN POC ASSERTION FAILURE: browser ceremony failed', true);
  } finally {
    if (session) {
      try {
        await session.close();
      } catch {
        cleanupFailed = true;
      }
    }
  }
  if (cleanupFailed) {
    return stop(state, 'WEBAUTHN POC CLEANUP FAILURE: browser session close failed', true);
  }
  return primary ?? stop(state, 'WEBAUTHN POC CLEANUP FAILURE: ceremony produced no result', true);
}
