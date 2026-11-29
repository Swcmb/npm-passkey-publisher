# Spec — npm OTP Injection Bridge (Task 7a)

Status: REVIEWED — independent spec review round 1 FAIL → revisions applied → round 2 PASS; round-2 Medium/Low resolved. Implementation pending (TDD RED in progress).
Date: 2026-11-29
Branch: `agent/task-7-npm-otp-injection` (from `agent/task-6-auth-broker-totp` @ `d517b4a`)
North star: `npm-passkey-publisher-implementation-plan.html` §8; Prompt.md §8.

## 1. Purpose

Complete the credential-to-npm challenge loop at the **code/integration boundary**: launch npm in a PTY, detect npm's one-time-password prompt in the PTY output, have the Authentication Broker supply a real RFC 6238 code, and write that code to the PTY stdin so npm's own `otplease()` validates it. The tool **does not bypass 2FA** — npm still performs all polling, retry, and validation; the tool only types the correct code at the right moment.

This task delivers a **real, injectable integration runner** with contract/security/unit evidence. A live npm 2FA ceremony (real account with 2FA enabled, real challenge, real Registry behavior) is **PENDING**: it needs external resources and explicit user authorization. The exact npm 11 prompt text is a **contract-only assumption** — no live npm 2FA prompt has been observed by this project. `term.write()` is likewise a **contract-only assumption** here: Task 5 verified spawn/onExit/kill, not stdin writing; this task verifies stdin writing through an injected fake worker only.

This is a **standalone injected boundary**: it is not reachable from the public `runNpmExec` path, which hardcodes all `brokerAutomation` flags to false (`src/npm-exec.ts:406-410`). There is no public CLI or production wiring in this task.

## 2. Verified contract facts (read from current source, 2026-11-29)

| Fact | Evidence |
|---|---|
| `createRealNpmPtyRunner` rejects any `brokerAutomation.* === true` (`'broker automation is prohibited at the process boundary'`) | `src/npm-pty-runner.ts:168-172` |
| The PTY worker is eval'd source + `workerData`; functions cannot cross into it via structured clone, so a provider callback must be invoked on the **main thread** | `src/npm-pty-runner.ts:87-145` |
| The main thread blocks in `Atomics.wait(meta, META_STATUS, STATUS_PENDING, timeoutMs)`; current SAB header is 16 bytes (3 Int32) + 1 MiB output. `Atomics.wait`/`notify` are **per-index**: a notify on `META_OTP_SEEN` does NOT wake a wait on `META_STATUS` | `src/npm-pty-runner.ts:18-24, 224-244`; JS Atomics semantics |
| Existing worker accumulates `onData` into a local `buf` and only writes SAB on `onExit` — the new worker MUST publish output incrementally or the main-thread detector cannot see the prompt | `src/npm-pty-runner.ts:114-124` |
| PTY output is a merged stdout/stderr stream with ANSI/OSC sequences; typed-input echo is a contract-only assumption. `stripAnsiSequences()` is available, but `redact()` does NOT mask a 6-digit code | `src/npm-pty-runner.ts:57-64`; `src/redact.ts:5-13` |
| `node-pty` `term.write()` sends bytes to PTY stdin — **contract-only assumption**, not verified by Task 5; verified here only via injected fake worker | Task 5 spec §2 (spawn/kill only); `src/npm-pty-runner.ts` (no `term.write` call) |
| `TotpProvider.readCode()` returns `{ ok, code?, source, verification, manualGate, reason? }`; the code is 6 digits | `src/auth-broker.ts:24-36` |
| Public CLI default runner stays recording; no public command/help/catalog change allowed | Task 5 spec §4 / docs truth |
| Empty child env breaks ConPTY (error 87); a populated env is mandatory | `src/npm-pty-runner.ts:212-222`; Task 5 spec §2 |

## 3. Interface contract

New module: `src/npm-otp-injection.ts`. **No change** to `npm-pty-runner.ts`, `auth-broker.ts`, `challenge-router.ts`, `npm-exec.ts`, or any public CLI/help/catalog string.

### 3.1 Types

```ts
import type { NpmProcessOptions, NpmProcessResult } from './npm-exec.js';

export interface OtpPromptDetector {
  (strippedOutput: string): boolean;
}

export interface OtpCodeSource {
  /** Returns a real one-time code. Called on the MAIN thread, never inside the worker. */
  readCode(): { ok: boolean; code?: string; reason?: string };
}

export interface OtpInjectionRunnerOptions {
  npmPath?: string;
  parentEnv?: Readonly<Record<string, string | undefined>>;
  /** Overall wall-clock timeout. Default 30_000. */
  timeoutMs?: number;
  /** Main-thread poll slice while waiting for worker status. Default 50. */
  pollSliceMs?: number;
  /** Secondary gate on the main thread. Injectable for tests. */
  detectOtpPrompt?: OtpPromptDetector;
  /** Worker factory, injectable for tests (fake worker captures stdin writes). */
  workerFactory?: OtpWorkerFactory;
}

export interface OtpSabMeta {
  readonly META_STATUS: number;
  readonly META_EXIT: number;
  readonly META_LEN: number;
  readonly META_OTP_SEEN: number;
  readonly META_CODE_READY: number;
  readonly META_CODE_LEN: number;
  readonly META_INJECTED: number;
  readonly META_RESERVED: number;
}

export interface OtpSabLayout {
  readonly headerFields: number;
  readonly headerBytes: number;
  readonly outputOffset: number;
  readonly outputBytes: number;
  readonly codeOffset: number;
  readonly codeBytes: number;
  /** Named fields (not Record<string, number>) so Atomics.* indices are `number`, not `number | undefined` under noUncheckedIndexedAccess. */
  readonly meta: OtpSabMeta;
}

/** Exported so injected fake workers use the same offsets, never hardcoded indices. */
export const OTP_SAB_LAYOUT: OtpSabLayout;

export interface OtpWorkerParams {
  readonly buffer: SharedArrayBuffer;
  readonly npmPath: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly pollIntervalMs: number;
  readonly layout: OtpSabLayout;
}

export interface OtpWorkerHandle {
  terminate(): Promise<number>;
}

export type OtpWorkerFactory = (params: OtpWorkerParams) => OtpWorkerHandle;

export interface OtpInjectionCall {
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  options: NpmProcessOptions;
  source: OtpCodeSource;
}

/**
 * NOTE: this is a DIFFERENT call shape from NpmProcessRunner (which is a
 * three-argument function). It cannot be passed as `npmProcessRunner` to
 * `runNpmExec`. It is a standalone injected boundary.
 */
export function createNpmOtpInjectionRunner(options?: OtpInjectionRunnerOptions): (
  call: OtpInjectionCall
) => NpmProcessResult;
```

### 3.2 Shared memory layout (single source of truth in module)

Header = 8 Int32 fields (32 bytes), then output area (1 MiB), then code area (64 bytes).

| Offset | Field | Writer | Meaning |
|---|---|---|---|
| 0 | META_STATUS | worker | 0 pending / 1 done / 2 error |
| 1 | META_EXIT | worker | child exit code |
| 2 | META_LEN | worker | output byte length (updated on every publish) |
| 3 | META_OTP_SEEN | worker | built-in detector matched → 1 |
| 4 | META_CODE_READY | main | main thread wrote code (or fail-closed empty) → 1 |
| 5 | META_CODE_LEN | main | code byte length |
| 6 | META_INJECTED | worker | worker wrote code to PTY stdin (or skipped) → 1 |
| 7 | META_RESERVED | — | 0 |

**Offset constants are defined once in the module as exported `OTP_SAB_LAYOUT` and interpolated into the eval'd `WORKER_SOURCE` template string**, so worker, main thread, and injected fake workers all share one source of truth (fake workers receive `layout` on `OtpWorkerParams`). `Atomics.notify` is issued per index for semantic completeness; **the main loop wakes by short-slice timeout polling of index 3, not by a notify on index 3** (a notify on index 3 never wakes a wait on index 0). The worker polls `META_CODE_READY` with `setInterval`, so it also does not rely on a notify.

### 3.3 Worker behavior (eval'd source, no injected functions)

- Spawn npm via `pty.spawn(npmPath, [...args], { name:'xterm-color', cols:80, rows:24, cwd, env })` with a populated env. No shell, no string concatenation.
- Accumulate `onData` into a local `buf` (raw, with ANSI/OSC). **On every `onData`, publish raw output to the SAB**: write bytes into the output area, update META_LEN, so the main thread can decode and detect at any time. This is required for the two-gate design; merely buffering locally until exit is insufficient.
- Apply a built-in conservative OTP regex to the **stripped** local buffer. On first match, publish the current output first (as above), then set META_OTP_SEEN=1 and notify on that index; use an `otpSeen` local flag so detection fires once.
- Poll with `setInterval` (default 50ms) for META_CODE_READY===1. On first readiness, read META_CODE_LEN bytes from the code area, decode UTF-8, `term.write(code + '\r')`, set META_INJECTED=1, clear the interval, and never inject again. If the code area is empty or malformed, write nothing and still set META_INJECTED=1 (fail closed). The worker never sees a reason string.
- `onExit`: if not finished, publish the final buffered output and update META_LEN once more (so a last chunk concurrent with exit is visible), then store exit code, set META_STATUS=1 (DONE), notify on index 0, clear timers, kill PTY. A worker-local kill timer enforces the overall timeout. Worker errors become STATUS_ERROR with redacted text; raw native text never reaches the result.

### 3.4 Main-thread loop (synchronous contract preserved)

- Run all safety checks before creating the worker (§3.6). Create SAB + worker only after checks pass.
- Loop with `Atomics.wait(meta, META_STATUS, STATUS_PENDING, pollSliceMs)` until DONE/ERROR or a `Date.now()` deadline exceeds `timeoutMs`. Each short slice is the mechanism that observes index 3; it is not a notification wake-up.
- When META_OTP_SEEN===1 and no injection attempt has been made: mark the attempt done **before** calling the source (so a source failure is never retried). Read META_LEN, decode the raw output bytes, strip ANSI/OSC, and require the injected `detectOtpPrompt()` to also return true. Recheck META_STATUS===PENDING (the child may have exited during `readCode()`); if it is no longer pending, do not write. Then call `call.source.readCode()` **exactly once**, on the main thread.
  - On `ok===true` with a non-empty `code`: copy its UTF-8 bytes into the code area, then `Atomics.store(meta, META_CODE_LEN, len)` **before** `Atomics.store(meta, META_CODE_READY, 1)`, then notify on index 4 — the worker polls READY and must observe the final LEN.
  - On failure/empty code: `Atomics.store(meta, META_CODE_LEN, 0)` first, then `Atomics.store(meta, META_CODE_READY, 1)` (fail-closed, no injection), then notify on index 4.
- **Two independent gates must both match** (worker regex + main-thread detector) before any code is written. A match in only one gate never injects.
- On timeout: terminate the worker, zero the code area, and return `EXIT_CODES.operationalFailure` with a redacted note. The worker-local timer also kills the PTY child.
- On DONE/ERROR: strip ANSI/OSC from the raw output, `redact()` it, then **scrub the exact injected code** from the string before constructing `NpmProcessResult.stdout` (see §3.7). Return `{ stdout, stderr:'', exitCode }` — identical shape to `NpmProcessResult`.

### 3.5 Default OTP prompt detection (contract-only assumption)

A conservative default detector matches case-insensitively: `one[- ]?time password`, `verification code`, `authenticator`, `2fa code`, and `otp` **only when co-occurring with** `code|password|enter|prompt` (a bare `otp` mention does not match). This is a **contract-only assumption** — npm 11's exact prompt text has not been observed live. Callers may inject a stricter detector; tests inject a deterministic one and include "mentions otp but not a prompt" negatives. Detection is a secondary gate (worker regex AND main-thread detector) — a single match is never sufficient.

### 3.6 Safety / fail-closed (main thread, before worker creation)

- Explicit opt-in required: `options.brokerAutomation.authAutomation === true` **and** `options.brokerAutomation.challengeInspection === true`; otherwise return `EXIT_CODES.policyBlock` with zero worker creation and zero provider calls. `providerSelection` must remain false (no provider switching at the process boundary; `challenge-router.ts:316-318` forbids dependency-level forcing).
- `options.globalConfigAccess !== 'none'` or `options.configMutation !== 'forbidden'` → policyBlock.
- `options.launcher.kind !== 'pty-stub'` or `options.launcher.verified !== false` → policyBlock.
- Secret-bearing argv/env rejected with the same patterns as Task 5, result `[REDACTED]`, zero worker creation.
- Empty child env → operationalFailure (ConPTY error 87), zero worker creation.
- A missing/invalid `call.source` → policyBlock, zero worker creation.

### 3.7 Secret hygiene

- The code's **only outward carriers** are the SAB code area and `term.write()` to PTY stdin. It is never placed in argv, child env, workerData, logs, `reason` fields, or the returned `NpmProcessResult`.
- Because PTY output may echo typed input, the DONE path scrubs the exact injected code from `stdout` after `stripAnsiSequences()` and `redact()` (both insufficient for a 6-digit numeric code) and before returning. Tests make the fake worker echo the code and assert no code in result/stdout/reason.
- `readCode()`'s `reason` is redacted before any use; the worker never sees a reason string.
- SAB code area is zeroed on DONE/ERROR/timeout before the SAB is released. This prevents later reads of shared bytes. **JS heap strings are subject to GC and cannot be guaranteed erased within this boundary** — the spec does not claim memory-level erasure.
- Injection is one-shot (META_INJECTED); a second prompt in the same child process does not trigger a second read. The tool never validates the code itself — npm does.

## 4. Non-goals (explicit)

- No Passkey/WebAuthn, no browser launcher, no `npm_config_browser` injection.
- No Registry network call attributable to this tool, no config mutation, no global/user npm config access.
- No change to public CLI command catalog, help, status strings, or `NpmExecLauncher` type. Public `exec --` stays the recording runner; there is no public/production wiring here.
- No claim that a live npm 2FA challenge has been answered. Evidence: contract/security/unit tested at the integration boundary; live ceremony PENDING.
- No provider switching/selection at the process boundary; the OTP source is injected by the caller.
- No substitution of OTP for password, recovery-code, or WebAuthn challenges.

## 5. Test plan (TDD, RED → GREEN)

- `test/unit/npm-otp-injection.test.ts`: default detector positives/negatives including "mentions otp but not a prompt"; SAB layout read/write; one-shot injection flag; code scrub.
- `test/contract/npm-otp-injection-contract.test.ts`: strict fake worker emits an OTP prompt, **publishes raw output to SAB and sets META_LEN before META_OTP_SEEN**; main thread calls an injected fake source exactly once; code written into SAB; fake worker captures `term.write(code + '\r')`; result shape is `NpmProcessResult`; no shell argv; populated env.
- `test/security/npm-otp-injection-security.test.ts`: opt-in absent → zero worker + zero provider calls + policyBlock; source failure → no stdin write and no retry; code never appears in argv/env/result/reason even when the worker echoes it; one-shot prevents replay; `META_OTP_SEEN=1` with `CODE_READY` never arriving → timeout terminates worker (no deadlock) with `terminate()` called once; DONE/ERROR/timeout zero the code area; unsafe options rejected; worker-regex-only and main-detector-only matches do NOT inject.
- RED first: all new tests fail against a missing module. GREEN after implementation.

## 6. Acceptance criteria

1. `createNpmOtpInjectionRunner()` returns a runner that detects an injected OTP prompt, calls the injected source once on the main thread, and writes the code returned by that source to PTY stdin through the fake worker — without changing `npm-pty-runner.ts` or any public CLI surface.
2. Explicit opt-in (`authAutomation` + `challengeInspection`) required; absent → policyBlock with zero worker/provider activity. `providerSelection` must stay false.
3. Two independent gates (worker regex + main-thread detector) must both match; the worker publishes output+META_LEN before setting META_OTP_SEEN so the main thread can read it.
4. One-shot injection; the exact code is scrubbed from echoed stdout; code never appears in argv/env/logs/result/reason; code area zeroed on DONE/ERROR/timeout.
5. Full 11-gate green; no regression in command/help/docs truth; new files enumerated in `docs/public-file-allowlist.txt` (spec, plan, `src/npm-otp-injection.ts`, 3 test files).
6. Independent spec review PASS; independent OCR review 0 Critical/High.

## 7. Truth labels

- This boundary: `Real npm PTY OTP-injection integration boundary (contract/unit/security tested; live npm 2FA ceremony PENDING; npm prompt text and term.write contract-only assumptions)`.
- Live npm 2FA challenge / real npm prompt observation / WebAuthn / Registry writes: `PENDING`.
