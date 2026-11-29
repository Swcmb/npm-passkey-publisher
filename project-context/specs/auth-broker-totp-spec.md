# Spec — Authentication Broker: KeePassXC TOTP Provider (Task 6b)

Status: DRAFT → independent spec review (round 1: FAIL, revisions applied; round 2 pending)
Date: 2026-11-29
Branch: `agent/task-6-auth-broker-totp` (from `feat/keepass-real-adapter` @ `8083e4a`, plus cherry-picked Task 5 @ `3966be7`)
North star: `npm-passkey-publisher-implementation-plan.html` §8 "真实 npm 进程执行与统一认证代理"; Prompt.md §8.

## 1. Purpose

npm's `otplease()`/2FA path keeps its own polling, retry, and validation logic. The tool must **not** bypass 2FA and must **not** replace npm's challenge handling. Instead, it supplies a real OTP value at the moment npm asks for one, using KeePassXC as the local credential source.

This task implements the **TOTP/Web-OTP provider** half of that broker: a real, injectable provider that (a) reads a TOTP seed from KeePassXC through the read-only adapter (contract-tested with an injected CLI; **real-CLI TOTP read is PENDING**), (b) computes a real RFC 6238 6-digit code, and (c) exposes that capability at the `readTotp` injection point of `challenge-router` while never letting the code or seed escape into argv, child env, logs, route results, or persistent state.

This task does NOT drive a real npm 2FA ceremony end-to-end (that is a later task: it needs a PTY stdin writer, a live npm account with 2FA, and explicit user authorization). This task delivers the **real credential-to-code computation boundary** with contract/security/unit evidence; the live npm challenge remains `PENDING`.

## 2. Verified contract facts (read from current source, 2026-11-29)

| Fact | Evidence |
|---|---|
| `RouteDependencies.readTotp?: () => { ok: boolean; reason?: string }` is the injection point; it carries no code value | `src/challenge-router.ts:68` |
| The `totp` branch requires `providerAllowed('totp', policy)` (i.e. `policy.priority` contains `totp` or alias `otp`), an injected `securePrompt()` returning a **non-empty** value, and `readTotp()` returning `ok`; it then returns `ok:false, decision:'use-totp'`, note says `Mock-or-contract-only TOTP route` | `src/challenge-router.ts:101-116, 281-290, 365-407` |
| `NpmExecBrokerAutomation` (`challengeInspection`/`providerSelection`/`authAutomation`) exists in the type but is hardcoded to all-false in `runNpmExec`; provider/challenge args are fail-closed | `src/npm-exec.ts:158-162, 406-410, 447-470` |
| `createKeepassAdapter` reads TOTP only when `verifiedOperations.totp === true`; default is `false` and returns `KEEPASS UNVERIFIED` failure. Its success result carries `note:'Mock/contract result only; no real database was opened.'` | `src/keepass-adapter.ts:123-128, 261-267, 309-322` |
| Keyfile-only unlock uses adapter-constructed `show -k <keyfile> --no-password -a Totp <db> <entry>` argv. **Assumption (contract-only, NOT real-CLI verified):** `show -a Totp` prints the TOTP seed (base32) in clear text. No TOTP case exists in `test/integration/keepass-real.integration.test.ts`, and `keepass-real-adapter-spec.md` §3 lists real TOTP reads as out of scope. | `src/keepass-adapter.ts:287-294`; `keepass-real-adapter-spec.md` §3 |
| `createRealKeepassCliRunner()` is a real, no-shell, env-isolated `execFileSync` boundary | `src/keepass-real-cli.ts` |
| `createRealNpmPtyRunner()` is a real PTY boundary (Task 5) but has no stdin-writer and no output-challenge detector | `src/npm-pty-runner.ts`; Task 5 spec §4 |
| KeePassXC `verification` label vocabulary: `fake-cli-contract` / `mock-or-contract-only` / `user-authorized-manual-gate` | `src/keepass-adapter.ts:18-22` |
| `redact()` from `src/redact.ts` only masks known secret formats (API keys/JWT-like); it does **not** mask an arbitrary base32 seed or a 6-digit code. A dedicated `safeReason()` is required. | `src/redact.ts:5-13` |

## 3. Interface contract

New module: `src/auth-broker.ts`. No change to `challenge-router.ts`, `auth.ts`, `npm-exec.ts`, or any public CLI command/help string.

### 3.1 Types

```ts
import type { KeepassAdapter, KeepassRoot, KeepassCliRunner, SecurePrompt, KeepassVerification } from './keepass-adapter.js';

export type TotpProviderKind = 'keepassxc-totp';

export interface TotpProviderConfig {
  /** Injected read-only KeePassXC adapter. */
  adapter: KeepassAdapter;
  /** cliPath/databasePath/entryReference/keyfilePath for the target entry. */
  root: KeepassRoot;
  /** Real or fake CLI runner, injected. Tests inject a strict fake. */
  cli: KeepassCliRunner;
  /** Explicit user authorization for TOTP reads. Default false. */
  verifiedTotp?: boolean;
  /** Fallback verification label for fail-closed/failure results. On success, the adapter's label is passed through. */
  verification?: KeepassVerification;
  /** Required for non-keyfile databases; never forwarded to child env/argv. */
  securePrompt?: SecurePrompt;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
}

export interface TotpCodeResult {
  readonly ok: boolean;
  /**
   * Real 6-digit code; present ONLY on ok. This is the SINGLE permitted carrier
   * of the code. It must never appear in RouteResult, asRouteDependency()'s
   * return value, argv, child env, logs, reason strings, or persistent state.
   */
  readonly code?: string;
  readonly source: 'keepassxc-totp' | 'unavailable';
  readonly verification: KeepassVerification;
  readonly manualGate: 'PENDING';
  readonly reason?: string;
}

export interface TotpProvider {
  readonly kind: TotpProviderKind;
  /** Compute a real RFC 6238 code from the injected KeePassXC source. */
  readCode(): TotpCodeResult;
  /** Compatible with RouteDependencies['readTotp']; drops the code, keeps decision. */
  asRouteDependency(): () => { ok: boolean; reason?: string };
}
```

### 3.2 Factory

```ts
export function createKeePassTotpProvider(config: TotpProviderConfig): TotpProvider;
```

- Must fail closed when `config.verifiedTotp !== true`: no CLI call, `readCode()` returns `{ ok:false, source:'unavailable', verification: config.verification ?? 'mock-or-contract-only', manualGate:'PENDING', reason:'KEEPASS UNVERIFIED: TOTP provider requires explicit verifiedOperations.totp authorization' }`.
- When authorized, `readCode()` calls `adapter.inspectEntry({ root, operation:'totp', cli, securePrompt })`. Any failure (including the adapter's own `KEEPASS UNVERIFIED` guard) is propagated as `{ ok:false, source:'unavailable', verification: config.verification ?? 'mock-or-contract-only', manualGate:'PENDING', reason: safeReason(...) }` — never throw. On success, `verification` is **passed through from `KeepassResult.verification`**.
- **Two independent guards must both be configured by the caller:** (1) `config.verifiedTotp === true` controls whether the provider itself makes any CLI call; (2) the adapter's `verifiedOperations.totp === true` controls whether the adapter permits the TOTP read. `verifiedTotp:true` does **not** auto-configure the adapter. Tests must cover `verifiedTotp:true` + default adapter (still fails) and `verifiedTotp:false` + permissive adapter (zero CLI calls).
- The adapter returns the base32 seed as `stdout[0]` (contract-only assumption per §2). Compute the code, then drop every local reference to the seed before returning. The seed and code are never written to argv, child env, config, logs, `reason`, or any persistent state.
- `computeTotp`/`decodeBase32` throws are caught by `readCode()` and converted to a redacted `reason`; raw error text never reaches the result.
- `asRouteDependency()` calls `readCode()` and returns only `{ ok, ...(reason ? { reason } : {}) }` so it plugs into `routeChallenge(..., { readTotp: provider.asRouteDependency() })` without widening the router contract.

### 3.3 RFC 6238 TOTP code computation (real algorithm)

```ts
export interface TotpComputeOptions {
  digits?: number;   // default 6
  periodSeconds?: number; // default 30
  algorithm?: 'sha1' | 'sha256' | 'sha512'; // default 'sha1'
}
export function computeTotp(seedBase32: string, epochMs: number, options?: TotpComputeOptions): string;
export function decodeBase32(value: string): Uint8Array;
```

- Strict base32 normalization: remove surrounding whitespace and `=` padding, uppercase, then reject any character outside `[A-Z2-7]` with a thrown `Error` that contains no secret material. No silent acceptance of malformed seed.
- `counter = Math.floor(epochMs / 1000 / periodSeconds)`, encoded as 8-byte big-endian.
- `hmac = createHmac(algorithm, decodedSeed).update(counterBytes).digest()`.
- Dynamic truncation (RFC 4226 §5.4): offset = last nibble of digest; take 4 bytes at offset, mask MSB, modulo `10**digits`, left-pad to `digits`.
- Correctness is proven against RFC 6238 Appendix B SHA-1 test vectors (seed `GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ`, T=59→`94287082`, T=1111111109→`07081804`, T=1111111111→`14050471`, T=1234567890→`89005924`, T=2000000000→`69279037`, T=20000000000→`65353130`). These are **8-digit** outputs, so tests pass `{ digits: 8 }` to `computeTotp`.

### 3.4 Secret hygiene

- The seed and the computed code are used only inside `readCode()`'s stack frame. `asRouteDependency()` discards the code immediately.
- No module-level cache of seed/code; no persistence; no inclusion in error strings.
- A private `safeReason(value: string, forbidden: readonly string[]): string` helper must replace the exact seed and the generated code with `[REDACTED]` before any text is placed in `reason`. `redact()` alone is insufficient (§2).
- Errors from `computeTotp`/`decodeBase32` are caught by `readCode()` and converted to a redacted `reason`; raw error text (which may include input bytes) never reaches the result.

## 4. Non-goals (explicit)

- No Passkey/WebAuthn provider, no browser launcher, no `npm_config_browser` injection.
- No PTY stdin writer and no npm-output challenge detector — the live npm 2FA ceremony is a later task and stays `PENDING`.
- No Registry network call, no config mutation, no global/user npm config access.
- No change to public CLI command catalog, help, status strings, or `NpmExecLauncher` type.
- No claim that a real npm 2FA challenge has been answered. Even with a real provider wired, `routeChallenge`'s TOTP note remains `Mock-or-contract-only TOTP route`; docs must not describe it as automated npm 2FA.
- No substitution of TOTP for password, recovery-code, or WebAuthn challenges.

## 5. Test plan (TDD, RED → GREEN)

- `test/unit/auth-broker.test.ts`: RFC 6238 SHA-1 test vectors with `{ digits: 8 }`; base32 decode (valid + invalid chars); time-step boundary; `computeTotp` digits/algorithm options.
- `test/contract/auth-broker-contract.test.ts`: strict fake KeePassXC CLI returns a known base32 seed; assert `readCode()` returns a correct code, `asRouteDependency()` shape, adapter argv (`show ... -a Totp`), and that `routeChallenge` with policy.priority containing `totp`, a non-empty `securePrompt`, and `readTotp: provider.asRouteDependency()` yields `decision:'use-totp'` with the provider dependency called exactly once.
- `test/security/auth-broker-security.test.ts`: `verifiedTotp=false` → zero CLI calls + fail-closed; `verifiedTotp:true` + default adapter → still fails (second guard); use the **actual seed and actual generated code** as forbidden sentinels and assert neither appears in serialized `reason`/`TotpCodeResult`(except `code`)/argv/env/route result/persistent state; adapter's own `KEEPASS UNVERIFIED` propagates; malformed base32 → redacted reason; no persistence.
- RED first: all new tests fail against missing module. GREEN after implementation.

## 6. Acceptance criteria

1. `createKeePassTotpProvider()` returns a provider whose `readCode()` computes a real RFC 6238 code from a seed read via the injected CLI (contract-tested; **real-cli TOTP integration PENDING**), passing all six Appendix B vectors.
2. `verifiedTotp !== true` → zero CLI calls and `readCode().ok === false`; adapter's `verifiedOperations.totp` gate is the second independent guard.
3. `asRouteDependency()` plugs into `routeChallenge` without changing `challenge-router.ts`.
4. Seed/code never appear in argv, child env, logs, `reason`, `RouteResult`, `asRouteDependency()` return, or persistent state; the code is carried **only** in `TotpCodeResult.code` (security test with actual seed/code sentinels).
5. Full 11-gate green; no regression in command/help/docs truth; new files explicitly enumerated and added to `docs/public-file-allowlist.txt`: spec, plan, `src/auth-broker.ts`, `test/unit/auth-broker.test.ts`, `test/contract/auth-broker-contract.test.ts`, `test/security/auth-broker-security.test.ts` (allowlist checks both no-missing-tracked and no-stale).
6. Independent OCR review: 0 Critical/High.

## 7. Truth labels

- This boundary: `Real TOTP credential-to-code computation boundary (contract/unit/security tested; real-cli TOTP read PENDING)`.
- Live npm 2FA challenge / PTY stdin injection / WebAuthn / Registry writes: `PENDING`.
