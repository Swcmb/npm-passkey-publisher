# Spec — WebAuthn Headless PoC (Task 8)

Status: REVIEWED — independent spec review round 1 **不通过** (4 High + 7 Medium + 2 Low) → all resolved → round 2 **条件通过** (2 Medium + 2 Low) → all resolved → round 3 **VERDICT: PASS**. No implementation exists yet (DSH Step 5 pending).
Date: 2026-11-29
Branch: `agent/task-8-webauthn-headless-poc` (from `agent/task-7-npm-otp-injection` @ `3afa434`)
North star: `npm-passkey-publisher-implementation-plan.html` §2/§5/§14/§16-Phase 2; Prompt.md §6.4, §8, §14, §15.
Evidence policy: Prompt.md §14.9 / §16 — contract/fake/mock results are NEVER reported as real npm/WebAuthn verification.

## 1. Purpose

Deliver a **code-level, injectable headless WebAuthn launcher boundary** for npm's Web OTP challenge, at the same tier as Task 5 (PTY runner), Task 6b (TOTP provider) and Task 7a (OTP injection bridge). This PoC supplies the **parsing/adaptation/orchestration primitives** that a future integration can wire into a real npm WebAuthn ceremony. It does **not** itself provide end-to-end headless Web OTP: per F1 and F7, npm only enters the `authUrl` branch when `stdin.isTTY && stdout.isTTY`, and that TTY is supplied by Task 5's PTY runner — **this task neither provides that TTY nor verifies that link**. Anyone reading this spec must not conclude that "headless Web OTP is solved".

npm keeps its own polling of `doneUrl`, its own retry and its own validation (F3/F4/F5). The tool does not patch npm, does not reimplement the Registry protocol, and does not bypass 2FA. The real npm WebAuthn challenge, real Playwright/Chromium execution, and real KeePassXC passkey material are all out of reach here (§8), so every result is labelled `contract-only` and the real-service gate stays `PENDING`.

This is a **standalone injected boundary**: no change to the public `runNpmExec` path (whose `brokerAutomation` flags remain all-false in `src/npm-exec.ts`), no public CLI/help/catalog change, no production enablement.

## 2. Verified contract facts (read from official source, 2026-11-29)

These are quoted from upstream source, not inferred. They are the ground truth this spec must not contradict.

| # | Fact | Evidence |
|---|---|---|
| F1 | `otplease()` throws immediately when `!process.stdin.isTTY || !process.stdout.isTTY` — no 2FA path runs without a TTY. | `npm/cli` `lib/utils/auth.js` |
| F2 | Web OTP triggers only when `err.code === 'EOTP' && err.body?.authUrl && err.body?.doneUrl`. | `npm/cli` `lib/utils/auth.js` |
| F3 | `webAuthOpener(createOpener(npm, 'Authenticate your account at'), authUrl, doneUrl, opts)` returns `{ token }`; the token is passed back as `otp` via `fn({ ...opts, otp })`. | `npm/cli` `lib/utils/auth.js` |
| F4 | `webAuthOpener` runs `Promise.all([opener(loginUrl,{signal}), webAuthCheckLogin(doneUrl,{...opts,cache:false},{signal})])`; whichever finishes first aborts the other. | `npm/npm-profile` `lib/index.js` |
| F5 | `webAuthCheckLogin`: `GET doneUrl`; status 200 with `content.token` → return `{token}`; status 202 → read `retry-after` (seconds) ×1000 and recurse; else throw `WebLoginInvalidResponse`. No max-attempt cap; bounded only by `AbortSignal`. | `npm/npm-profile` `lib/index.js` |
| F6 | `replaceDoneUrlOrigin` rewrites only when done host is `registry.npmjs.org`, to the configured registry origin, preserving path prefix. Non-npmjs hosts are left untouched. | `npm/npm-profile` `lib/index.js` |
| F7 | npm's `browser` config: `false` → print URL only; `true` → system opener; String → custom command. `openUrlPrompt` returns early when `browser === false \|\| !stdin.isTTY \|\| !stdout.isTTY`, else prompts `Press ENTER to open in the browser...`. **F7 establishes config semantics, NOT which concrete origins are allowed.** | `npm/cli` `lib/utils/open-url.js`; npm docs `browser` config |
| F8 | `@npmcli/promise-spawn` `open()` forces `shell:true` and appends the URL (shell-escaped) to the **end of the command string**. It is NOT `%s` substitution and NOT a direct `spawn(command,[url])` argv call. A custom browser command is executed via `sh -c "<command> <escaped-url>"` (or `cmd.exe /d /s /c`). | `@npmcli/promise-spawn` `lib/index.js` |
| F9 | `assertValidUrl` in `open-url.js` accepts only `http:`/`https:` protocols. **F9 establishes protocol, NOT a specific origin allowlist.** | `npm/cli` `lib/utils/open-url.js` |
| F10 | Playwright Credentials API (v1.61+): `context.credentials.create(rpId, { id, privateKey, publicKey, userHandle, signCount })` then `context.credentials.install()`; `install()` must precede any page touching `navigator.credentials`. Fields are base64url; `privateKey` = PKCS#8 DER, `publicKey` = SPKI DER. | `playwright.dev/docs/api/class-credentials` |
| F11 | `src/webauthn-bridge.ts` is a pure injected feasibility validator; it launches no browser, performs no network/registry/credential-store/filesystem writes, hardcodes `DEFAULT_WEBAUTHN_FEATURE_STATE` (`experimental`/`disabled`/`PENDING`), uses a module-private `isDefaultFeatureState()` deep-field check plus an enablement regex, and calls `seenChallenges.add()` immediately before `createBrowserContext()`. | `src/webauthn-bridge.ts:6-16,143-159,184-188,220-223,252` |
| F12 | `npm_config_browser` set on the npm child process is the only intended injection point; the user's global npm config must not be modified. | implementation plan §5 step 2; Prompt.md §8 |
| F13 | `package.json` currently has NO Playwright dependency; only `node-pty`. The isolated test KDBX has no passkey entry. | `package.json`; `D:/npm-passkey-test-resources` |
| F14 | `src/redact.ts` `SECRET_PATTERNS` match only `sk-`/`ghp_`/`github_pat_`/`AIza`/`AKIA`/`xox*`/JWT shapes. It does **not** match URLs or PEM blocks. | `src/redact.ts:5-29` |

## 3. Scope

### 3.1 In scope (this task)
- **Launcher invocation parsing**: given the shell-appended argv from npm's `open()` call, extract and validate the URL against a strict npm-origin allowlist (F7/F8/F9).
- **Web OTP challenge observation**: given an EOTP body shape `{ authUrl, doneUrl }`, validate both URLs and return a normalized challenge or a safe stop. Observation only — no polling reimplementation (F4/F5).
- **Passkey credential in-memory adaptation**: convert KeePassXC passkey fields into the base64url Playwright Credentials seed shape (F10), in memory only. The concrete PEM block type is a **contract-only assumption** (§4.3), not a verified fact.
- **Headless ceremony orchestration** via injected `HeadlessBrowserFactory` + `ManualConfirmGate`, fail-closed by default, with immutable feature-state gate (F11).
- **Freshness/replay defense** for challenges (hash + seen-set), with explicit atomic timing (§4.5).
- **Unit / contract / security tests** with injected fakes. No real browser, no real npm, no real passkey.

### 3.2 Explicitly out of scope (non-goals)
- No real Playwright/Chromium install or launch; no download of browser binaries.
- No real npm child process, PTY prompt handling, or `doneUrl` polling.
- No real KeePassXC passkey read (test KDBX has no passkey entry; internal protected attributes are not a stable API — Prompt.md §6.3).
- No independent executable launcher binary, no public CLI/help/catalog changes, no `runNpmExec` wiring.
- No production enablement; no bypass of 2FA; no long-lived token.
- No writing private key material to disk, argv, env, logs, state DB or browser storage state.

## 4. Interface contract

New module: `src/webauthn-headless-poc.ts`. **No change** to `webauthn-bridge.ts`, `npm-exec.ts`, `challenge-router.ts`, `auth-broker.ts`, `npm-pty-runner.ts`, or any public CLI/help/catalog string. It may import `DEFAULT_WEBAUTHN_FEATURE_STATE`, `WebAuthnFeatureState`, `WebAuthnSeenChallenges`, `WEBAUTHN_CONTRACT` from `webauthn-bridge.ts` (F11); `isDefaultFeatureState()` is module-private there, so §4.5 restates its semantics rather than importing it.

### 4.1 Launcher invocation parsing

```ts
export interface LauncherInvocation {
  /** argv of a Node launcher: [node, script, url, ...]. Minimum 3 tokens. */
  readonly argv: readonly string[];
}

export type ParsedLauncherUrl =
  | { readonly ok: true; readonly url: string; readonly origin: string }
  | { readonly ok: false; readonly reason: LauncherRejectReason };

export type LauncherRejectReason =
  | 'too-few-argv' | 'invalid-url' | 'non-https' | 'origin-not-allowed'
  | 'userinfo-forbidden';

/** Contract-only assumption, NOT a fact from F7/F9 — see the note below. */
export const NPM_LAUNCHER_ALLOWED_ORIGINS: ReadonlySet<string>;

export function parseLauncherInvocation(
  invocation: LauncherInvocation,
  allowedOrigins?: ReadonlySet<string>
): ParsedLauncherUrl;
```

Rules:
- The URL is the **last** argv token (F8 shell-append). This holds only under a stated precondition: the caller (future launcher) must guarantee the command string ends with exactly one shell-token URL and no trailing flags. The caller must follow sh/cmd.exe escaping conventions; `?`, `&`, `#`, `%` and spaces in sh and `cmd.exe /d /s /c` must be covered by contract tests. For a Node launcher, argv is `[node, script, url, ...]`: require **at least 3 tokens** and read the last token; reject `too-few-argv` when fewer than 3. (A 2-token argv would put `script` in the URL slot and fail URL parsing anyway; the explicit 3-token floor makes the precondition unambiguous.)
- Parse with `new URL(value)`; require protocol `https:` (F9) and exact origin membership in `allowedOrigins` (default `NPM_LAUNCHER_ALLOWED_ORIGINS` = `https://www.npmjs.com`, `https://registry.npmjs.org`).
- Reject any userinfo (`username`/`password`) in the URL — secret hygiene.
- **Reason hygiene (F14)**: on every failure return a fixed `LauncherRejectReason` enum string. NEVER interpolate the URL or any raw input into a reason. `redact()` from `src/redact.ts` does NOT cover URLs and is therefore NOT used for this purpose. Contract/security tests assert the reason is exactly one of the enum values and contains no `https://`, no query string and no userinfo.
- `parseLauncherInvocation` is a pure function: no shell, no network, no spawn.

> Contract-only assumption (mark, do NOT claim as verified): that npm's real `authUrl` host is one of the two allowlisted origins. Neither F7 nor F9 establishes this. Fail-closed is intentional. Extending this allowlist requires a reviewed change that also re-checks the rpId suffix relation (§4.3), and a real challenge observation.

### 4.2 Web OTP challenge observation

```ts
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

export function observeWebOtpChallenge(
  challenge: WebOtpChallenge,
  allowedOrigins?: ReadonlySet<string>
): ChallengeObservation;
```

Rules:
- Both URLs must parse, be `https:`, and have allowlisted origins (same contract-only allowlist as §4.1).
- `authUrl` and `doneUrl` must be distinct after normalization by `origin + pathname` (not raw string equality, which is bypassed by a trailing slash or reordered query).
- Fixed enum reasons only (F14); never echo input.
- Doc comment must state in substance F4/F5: "npm's webAuthOpener polls doneUrl and retries the original command with the returned token; this function only validates the pair and never polls."
- No `token`/`otp` field is accepted or produced here.
- F6's rewrite of doneUrl to a custom registry origin is **out of scope** for this PoC and is recorded as an open question; do not add a second allowlist that would mis-reject a future custom-registry doneUrl.

### 4.3 Passkey credential in-memory adapter

```ts
export interface KeePassPasskeyFields {
  readonly rpId: string;
  readonly credentialId: string;      // base64url (normalized here); MUST be non-empty
  readonly privateKeyPem: string;     // PEM; block type is a contract-only assumption (below)
  readonly publicKeyPem?: string;     // PEM SPKI; if absent, derive from privateKey via node:crypto
  readonly userHandle?: string;       // base64url; default ''
  readonly signCount?: number;        // default 0
}

export interface PlaywrightCredentialSeed {
  readonly rpId: string;
  readonly id: string;           // base64url credential id
  readonly privateKey: string;   // base64url PKCS#8 DER
  readonly publicKey: string;    // base64url SPKI DER
  readonly userHandle: string;   // base64url
  readonly signCount: number;
}

export type CredentialAdaptRejectReason =
  | 'empty-credential-id' | 'malformed-base64url' | 'malformed-pem'
  | 'unsupported-key-format' | 'rp-id-mismatch' | 'public-key-derivation-failed';

export type CredentialAdaptResult =
  | { readonly ok: true; readonly seed: PlaywrightCredentialSeed }
  | { readonly ok: false; readonly reason: CredentialAdaptRejectReason };

export function adaptPasskeyCredential(
  fields: KeePassPasskeyFields
): CredentialAdaptResult;
```

Rules:
- Strip PEM armor (`-----BEGIN/END ...-----`), whitespace, base64-decode to DER, base64url-encode. Use `node:crypto` only for encoding; no file I/O.
- **Contract-only assumption, NOT a verified fact**: KeePassXC's `KPEX_PASSKEY_PRIVATE_KEY_PEM` is PKCS#8 (`PRIVATE KEY`) and the public key is SPKI (`PUBLIC KEY`). Real entries might be SEC1 (`EC PRIVATE KEY`). Therefore: if the private PEM block type is `EC PRIVATE KEY` (SEC1), convert it to PKCS#8 with `node:crypto.createPrivateKey()` + `export({ type: 'pkcs8', format: 'der' })` rather than rejecting. Reject only on genuinely undecodable input (`unsupported-key-format`). When real passkey material becomes available, verify the format first and update this rule.
- `publicKeyPem` absent: derive the SPKI DER from the private key with `node:crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' })`; never emit an empty `publicKey` (F10 requires a real SPKI DER). If derivation fails → `public-key-derivation-failed`.
- Validate `rpId` equals `WEBAUTHN_CONTRACT.rpId` (`npmjs.com`) — never accept arbitrary RP ID (Prompt.md §14.4). Additionally require the authUrl origin (from §4.2) to be a legal suffix/origin of that rpId; because this function only receives fields, the caller (§4.5) must enforce the authUrl↔rpId relation after §4.2.
- Normalize base64url inputs; reject empty `credentialId` explicitly (`empty-credential-id`).
- Fixed enum reasons only (F14); reasons must never include PEM content, key bytes, credentialId or userHandle.
- **Private-key lifetime**: the seed holds the private key in a JS string in memory. State explicitly that JS strings cannot be securely zeroized; the guarantee is "never persisted / never in argv/env/log", NOT "unobservable in process memory". No `.passkey` file, no storage-state write.

### 4.4 Headless browser + manual gate (injected)

```ts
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
  /**
   * Resolves true only after an explicit out-of-band user confirmation.
   * `signal` is aborted on timeout; a well-behaved gate should honor it.
   */
  confirm(request: ManualConfirmRequest, signal?: AbortSignal): Promise<boolean>;
}
```

The factory/gate are caller-supplied. This module never imports Playwright and never opens a visible UI. A real factory (Playwright) and a real interactive gate are **PENDING**. `ManualConfirmGate.confirm` is async so a real out-of-band confirmation can be implemented without blocking the event loop. The runner creates an `AbortController`, passes its `signal` to `confirm`, and applies `confirmTimeoutMs` (default 30_000) via `Promise.race`. **Timeout semantics (soft timeout, declared explicitly)**: on timeout the runner aborts the signal, abandons waiting and ignores any later resolution of the gate promise; it does NOT cancel work already started inside a gate that ignores the signal. This is sufficient for fail-closed here (no browser is opened on timeout), but a real gate should honor the signal to avoid leaking a pending confirmation. On timeout, gate throw, or resolved false → `needs-user-action` with a fixed reason. Contract tests cover a resolved-true gate, a resolved-false gate, a rejecting gate, a timeout, and a gate that observes `signal.aborted`.

### 4.5 Ceremony runner

```ts
export interface HeadlessCeremonyRequest {
  readonly challenge: WebOtpChallenge;
  readonly credential: KeePassPasskeyFields;
  readonly issuedAt: string;             // ISO timestamp for freshness
  readonly featureState?: WebAuthnFeatureState;
}

export interface HeadlessCeremonyDeps {
  readonly now: () => number;
  readonly browserFactory: HeadlessBrowserFactory;
  readonly manualConfirm: ManualConfirmGate;
  readonly seenChallenges: WebAuthnSeenChallenges;   // REQUIRED (no silent fail-open)
  readonly allowedOrigins?: ReadonlySet<string>;
  readonly confirmTimeoutMs?: number;                // default 30_000
}

export interface HeadlessCeremonyResult {
  readonly ok: boolean;
  readonly decision: 'stop' | 'needs-user-action' | 'contract-passed';
  readonly exitCode: number;
  readonly writes: 0;                    // this module itself performs 0 writes
  readonly manualGate: 'PENDING';        // real human gate status, not the fake gate result
  readonly verification: 'mock-or-contract-only';
  readonly featureState: WebAuthnFeatureState;
  readonly gateEvaluated: boolean;       // whether the injected gate was actually called
  readonly note?: string;
  readonly error?: string;
}

export function runHeadlessCeremony(
  request: HeadlessCeremonyRequest,
  deps: HeadlessCeremonyDeps
): Promise<HeadlessCeremonyResult>;
```

**Decision → exitCode mapping** (consistent with `src/exit-codes.ts` usage in `webauthn-bridge.ts`; locked here so implementers do not guess):

| Decision | Condition | `ok` | `exitCode` |
|---|---|---|---|
| `contract-passed` | All gates passed; fake browser + fake gate completed | `true` | `EXIT_CODES.success` |
| `needs-user-action` | gate resolved false, threw, or timed out | `false` | `EXIT_CODES.userActionRequired` |
| `stop` | any other validation failure, replay hit, or cleanupError override | `false` | `EXIT_CODES.policyBlock` |

`writes: 0` holds for every row (this module never writes). `manualGate: 'PENDING'` denotes the *real* human gate status regardless of the injected fake gate's result; `gateEvaluated` records whether the fake gate was actually called.

Orchestration order (each failure is a fixed-enum reason, never interpolated input):
1. **Feature gate**: resolve `state = request.featureState ?? DEFAULT_WEBAUTHN_FEATURE_STATE` — *omission defaults to the safe value*, it never skips the gate. Reject unless `state` deep-equals the default on all three keys (`feature`, `passkeyAutomation`, `realGate`) using F11's `isDefaultFeatureState` semantics, AND none of its serialized values match an enablement pattern (`enable|enabled|production|passed|verified|complete|true`, case-insensitive). → `stop` on failure.
2. `observeWebOtpChallenge` → on failure `stop`.
3. Enforce the authUrl-origin ↔ rpId relation (§4.3) **only on `authUrl`**: its origin must equal `WEBAUTHN_CONTRACT.origin` (`https://www.npmjs.com`), whose host `www.npmjs.com` is a subdomain of rpId `npmjs.com`. The `doneUrl` is NOT subject to this rpId check — it is validated only by the allowlist in §4.2 (F6 may rewrite it to a configured registry origin such as `https://registry.npmjs.org`, whose registrable domain is `npmjs.org`, not `npmjs.com`; enforcing the rpId suffix on it would wrongly reject a legitimate value). The second allowlist entry (`https://registry.npmjs.org`) therefore serves `doneUrl`/custom-registry scenarios, not `authUrl`. → `stop` on authUrl mismatch.
4. **Freshness**: `ts = Date.parse(request.issuedAt)`; reject if `Number.isNaN(ts)` (explicit), `now() - ts < 0`, or `now() - ts > WEBAUTHN_CONTRACT.freshnessMs`. → `stop`.
5. **Replay (atomic)**: `fp = sha256(authUrl + '|' + doneUrl)` (full strings; if authUrl carries a one-shot `state`, a different state is a different challenge by design — recorded in §10). If `seenChallenges.has(fp)` → `stop`. Immediately call `seenChallenges.add(fp)` **synchronously here, before any `await`**, so two concurrent calls cannot both pass the check (closes the TOCTOU window). Challenges are NOT rolled back on later failure — a challenge that reached the gate/browser is considered consumed; fail-closed on replay takes priority. If `add()` throws → `stop`.
6. `adaptPasskeyCredential` → on failure `stop`.
7. `manualConfirm.confirm(...)` with `confirmTimeoutMs` via `AbortSignal`; set `gateEvaluated = true` just before calling. If false, throws, or times out → `needs-user-action`; no browser created.
8. `let session: HeadlessBrowserSession | undefined; let primary: Result | undefined; let cleanupError: unknown;` then: `session = browserFactory.create({headless:true, isolated:true})` → `seedCredential` → `installAuthenticator` → `navigate(authUrl)` → `primary = contract-passed`. In `finally`, if `session` exists, `await session.close()` and capture any error into `cleanupError`. If `create()` itself throws, there is no session to close. `close()` must be awaited and its rejection caught (never unhandled).
9. **Cleanup priority** (mirrors F11 `webauthn-bridge.ts:270-282`): a `cleanupError` OVERRIDES `primary` → `stop` with the cleanup reason; otherwise return `primary` (or `stop` if none). A table of create/seed/install/navigate/close failure combinations with the winning result must be covered by contract tests where fakes throw simultaneously.
10. Success → `contract-passed`, `verification: 'mock-or-contract-only'`, `manualGate: 'PENDING'`, `gateEvaluated: true`, `writes: 0`. No real assertion, no token, no doneUrl polling.

## 5. Security invariants

1. **No 2FA bypass**: npm owns polling/retry/validation (F3/F4/F5). No token is produced by this module.
2. **Strict origin allowlist**: only npm official HTTPS origins, marked contract-only (§4.1); arbitrary RP ID rejected; authUrl↔rpId relation enforced (§4.3).
3. **No secret in argv/env/log**: URL with userinfo rejected; fixed enum reasons never interpolate URL/PEM/key/credentialId/userHandle (F14); `redact()` used only for unrelated generic error text, not as a substitute for enum reasons.
4. **Manual confirmation**: user presence is a real gate (async, timeout-bounded); no silent automation of passkey confirmation (user chose "接受人工确认"). Injected gates must not log or persist `ManualConfirmRequest` fields; this is a caller contract to be asserted in docs.
5. **Immutable feature state**: omission defaults to safe value; enablement rejected (F11).
6. **Freshness + atomic replay**: stale/future/replayed challenges rejected; `add()` before any `await` (§4.5 step 5).
7. **Fail-closed**: every validation failure → a fail-closed result (`EXIT_CODES.policyBlock` for `stop`, `EXIT_CODES.userActionRequired` for `needs-user-action`; see the mapping table in §4.5), consistent with `webauthn-bridge.ts`.
8. **Private key never persisted**: in-memory string only; no `.passkey` file, no storage state, no argv/env; JS-string zeroization limitation documented honestly.
9. **No dependency addition without authorization**: Playwright is NOT added in this task (F13).

## 6. Evidence layering (must be preserved in docs)

| Capability | Label after this task |
|---|---|
| Launcher URL parsing / origin allowlist | `Contract/unit/security tested (pure functions; allowlist is contract-only)` |
| Web OTP challenge observation + freshness/replay | `Contract/unit/security tested (injected fakes; atomic add)` |
| Passkey PEM→base64url adaptation | `Contract/unit/security tested (synthetic vectors; real KeePassXC PEM format UNVERIFIED)` |
| Ceremony orchestration with injected browser + manual gate | `Contract-tested (fake async factory/gate)` |
| Real Playwright/Chromium launch and WebAuthn assertion | `PENDING` |
| Real npm EOTP challenge, `authUrl` open, `doneUrl` polling, token retry | `PENDING (real-service; requires maintainer-run test)` |
| Real KeePassXC passkey read | `BLOCKED (test KDBX has no passkey entry; internal protected attrs not a stable API)` |
| Public CLI / production wiring | `PENDING (brokerAutomation flags remain all-false)` |

## 7. Test plan

- **unit** (`test/unit/webauthn-headless-poc.test.ts`): `parseLauncherInvocation` (argv shape, https-only, allowlist hit/miss, userinfo rejection, enum reasons contain no URL); `observeWebOtpChallenge` (valid pair, normalized distinctness, bad origin, non-https, F6 custom-registry left untouched); `adaptPasskeyCredential` (synthetic PKCS#8 and SEC1→PKCS#8 DER vectors, SPKI derivation when publicKeyPem absent, malformed PEM, rp-id mismatch, empty credentialId, malformed base64url, enum reasons contain no key material); exported surface.
- **contract** (`test/contract/webauthn-headless-poc-contract.test.ts`): injected fake factory records seed/install/navigate/close order; fake async gate (true/false/throw/timeout); assert default feature-state resolution and enablement rejection; assert replay `add()` happens before the first `await` via a fake seen-set; assert cleanup-error override with simultaneous throws; assert source contains no polling implementation symbols (reverse assertion against `webAuthCheckLogin`/`doneUrl` GET), replacing the fragile comment-string assertion.
- **security** (`test/security/webauthn-headless-poc-security.test.ts`): production enablement → stop; wrong origin/RP ID → stop; stale + NaN + replayed challenge → stop; manual gate false/throw/timeout → no browser; private key/credentialId/userHandle never appear in result/reason; argv/env/secret hygiene; close always awaited; `writes: 0` in all results.
- **No real-service test** in this task; real npm WebAuthn remains opt-in/manual and out of scope.

## 8. Dependencies & blockers

- Playwright not installed (F13): NOT added here; a real factory is PENDING and needs explicit install authorization.
- Test KDBX has no passkey entry (F13): real passkey read BLOCKED; user accepted manual confirmation for any future passkey step.
- Real npm WebAuthn challenge needs a maintainer-run, explicitly authorized test on the isolated account; not attempted here.

## 9. Acceptance criteria (task-level, evidence-honest)

- New module + 3 test files (exact paths in §7) exist; RED → GREEN demonstrated: the 3 test files fail with `ERR_MODULE_NOT_FOUND` before the module exists, then pass after implementation.
- Full 11-gate chain green, each gate a concrete `package.json` script: `lint`, `typecheck`, `test:unit`, `test:contract`, `test:integration`, `test:security`, `test:webauthn:contract`, `test:phase-gates`, `test:e2e`, `check:license`, `check:public-hygiene`.
- Independent spec review `VERDICT: PASS` before implementation (DSH Step 4).
- OCR gate PASS (Non-DSH Delegation Mode, local `ocr` CLI) before commit; evidence file under `.superpowers/sdd/cce/`.
- Docs truth: `docs/feature-status.md`, `devnotes/DEVNOTES.md`, `docs/public-file-allowlist.txt`, `PLAN.md` updated with the §6 evidence labels. `public-file-allowlist.txt` is hygiene metadata required by the repo's public-repo rule, not a public CLI/feature change. No claim of real WebAuthn verification.
- No public CLI/help/catalog change; `runNpmExec` flags unchanged; no Playwright dependency added.
- Commit + push after gates; PR creation only with explicit user authorization (Prompt.md §2.1 / external write).

## 10. Open questions (carry into real integration, do not resolve by assumption)

- KeePassXC `KPEX_PASSKEY_PRIVATE_KEY_PEM` real block type: PKCS#8 `PRIVATE KEY` vs SEC1 `EC PRIVATE KEY`. §4.3 handles both; confirm against a real entry when available.
- `@npmcli/promise-spawn` `open()` escaping under sh vs `cmd.exe /d /s /c`: confirm the "last argv token" assumption on both platforms with a real launcher.
- Playwright `credentials.create` tolerance for an empty `publicKey`: avoided by deriving SPKI (§4.3); verify in a real browser test.
- F6 custom-registry `doneUrl` rewrite: out of scope here; a future integration must decide whether to validate the rewritten origin.
- Replay fingerprint with a one-shot `state` in authUrl: §4.5 uses full strings, so a changed `state` yields a new fingerprint (different challenge by design); confirm against real npm behavior whether logical-challenge dedup is needed.
