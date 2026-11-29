# Spec — Real npm PTY Runner (Task 5)

Status: DRAFT → independent review required
Date: 2026-11-29
Branch: `agent/task-5-npm-pty-runner` (from `origin/main` @ `a841b70`)
North star: `npm-passkey-publisher-implementation-plan.html` §8 "真实 npm 进程执行与统一认证代理"; Prompt.md §8.

## 1. Purpose

Replace the `exec --` recording stand-in with an **opt-in real process boundary** that launches the user's installed npm CLI inside a PTY/ConPTY, preserving the `isTTY` semantics npm's `otplease()` requires for Web OTP / interactive 2FA. This is the foundation later tasks (Authentication Broker, Passkey bridge) build on.

This task delivers the **process + TTY boundary only**. It does NOT select a credential provider, open a browser, call the Registry, or write npm config.

## 2. Verified environment facts (observed 2026-11-29)

| Fact | Evidence |
|---|---|
| `node-pty@1.1.0` installs on Node 24.22.2 / win32-x64 | `npm install` exit 0; prebuilds `pty.node`/`conpty.node`/`conpty.dll`/`OpenConsole.exe`/`winpty*` present under `prebuilds/win32-x64` |
| No MSVC toolchain required | prebuilds shipped; `prebuild.js` + `post-install.js` deploy ConPTY DLLs from `third_party/conpty` offline |
| Module loads and spawns a real PTY | `pty.spawn(process.execPath, ['-e', ...], {name:'xterm', cols, rows})` → received `PTY_OK` + ConPTY ANSI sequences, `onExit exitCode=0`, `term.kill()` works |
| **Empty env breaks spawn** | `env:{}` → native `connect()` throws "Cannot create process, error code: 87". `windowsTerminal.js:opt.env=opt.env||process.env`; empty object is truthy → empty env block reaches ConPTY. Must pass a populated env. |
| ConPTY emits ANSI escape sequences | `\x1b[?9001h...` prefix + `\x1b]0;<title>\x07` OSC title on output; stdout/stderr are a merged PTY stream. |
| `conpty_console_list_agent.js` "AttachConsole failed" is non-fatal noise on rapid successive spawns; main path unaffected. |
| node-pty loads **inside a Worker thread**; `Atomics.wait` on the main thread blocks until the worker signals `onExit`. Probe: real PTY spawned in worker, main thread `Atomics.wait` returned `ok` after 1180ms with `status=1, exitCode=0`; output `WORKER_PTY_OK` + ANSI captured. This is the mechanism that satisfies the synchronous `NpmProcessRunner` contract. |

## 2b. Synchronous-contract architecture (verified)

`runNpmExec` / `runCli()` are synchronous and call `NpmProcessRunner` expecting a synchronous `NpmProcessResult`. node-pty is async/event-driven. Resolution: the real runner spawns a `Worker` (eval'd source, node-pty loaded inside) that owns the PTY event loop; the worker writes stdout/exitCode into a `SharedArrayBuffer` and calls `Atomics.notify`; the main thread blocks in `Atomics.wait` (bounded by `timeoutMs`) then reads the buffer. On timeout the main thread calls `worker.terminate()` and kills the PTY. All safety checks run on the main thread **before** any worker is created. Tests inject a fake `spawn`+`Worker` so no real thread/process is created.

## 3. Interface contract

Implement `NpmProcessRunner` from `src/npm-exec.ts`:

```ts
export type NpmProcessRunner = (
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  options: NpmProcessOptions
) => NpmProcessResult;

export interface NpmProcessResult {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
}
```

New module: `src/npm-pty-runner.ts`.

### 3.1 Factory

```ts
export interface RealPtyRunnerOptions {
  /** Milliseconds before the child is killed. Default 30_000. */
  timeoutMs?: number;
  /** Worker factory, injectable for tests (fake worker running a fake PTY). */
  workerFactory?: PtyWorkerFactory;
  /** npm CLI path override; else resolve from env/platform default. */
  npmPath?: string;
  /** Parent env source for the minimal-env fallback; defaults to process.env. */
  parentEnv?: Readonly<Record<string, string | undefined>>;
}
export function createRealNpmPtyRunner(options?: RealPtyRunnerOptions): NpmProcessRunner;
```

`PtyWorkerFactory` creates a `Worker`-like object that, given a `SharedArrayBuffer` and spawn params, runs the PTY event loop and writes `{status, exitCode, output}` into the buffer. The production factory uses `node:worker_threads` + lazy `import('node-pty')` **inside the worker** (module stays importable when node-pty absent; fail-closed at call time). Tests inject a strict fake worker; no test creates a real thread/process by default.

### 3.2 Enablement gate — fail-closed by default

- The real runner is **never** the default for `exec --`. `createExecRouteContext` continues to use `createRecordingNpmProcessRunner()` unless a caller injects the real runner programmatically.
- A config/env opt-in switch (e.g. `NPM_PASSKEY_REAL_PTY=1`) must be present AND explicit for any CLI wiring; absent switch → recording stand-in. This task does not change the public CLI default.
- The real runner refuses to run if required safety options are absent or wrong: `options.globalConfigAccess !== 'none'`, `options.configMutation !== 'forbidden'`, `options.brokerAutomation.* === true`, or `options.launcher.kind !== 'pty-stub'`. Refusal = `exitCode = EXIT_CODES.policyBlock`, result stderr `[REDACTED]` note.

### 3.3 argv / env safety

- `args` are passed as a **separate argv array** to `pty.spawn(npmPath, args, ...)` — **no shell**, no string concatenation, no `cmd.exe /c` wrapper. This defeats shell injection.
- Command is resolved from `NPM_PASSKEY_NPM_PATH` if set, else `process.env.npm_execpath`-derived npm CLI, else platform default (`npm.cmd` on win32, `npm` elsewhere). Resolution is explicit and logged (redacted) — never a guessed shell builtin.
- `env` is the caller-supplied allowlist object. It **must be non-empty**; if empty, the runner injects only `PATH`/`SystemRoot`/`TEMP`/`TMP`/`USERPROFILE`/`HOME` from the parent (allowlisted) to satisfy ConPTY, then the caller's allowlisted keys. Never `env:{}`.
- Reject secret-bearing argv/env using the same `SECRET_FLAG_PATTERN` / `SECRET_ENV_NAME_PATTERN` as `npm-exec.ts` before spawn. On rejection: `exitCode = EXIT_CODES.policyBlock`, no process spawned.

### 3.4 TTY + cancellation + exit code

- `pty.spawn(..., { name: 'xterm-color', cols: 80, rows: 24, cwd, env })` with a populated env → `isTTY` preserved. No `visibleUi` / no new window (`windowsHide`-equivalent via ConPTY).
- Accumulate `onData` chunks into a single buffer. Because PTY merges stdout/stderr and adds ANSI/OSC control sequences, strip ANSI escape sequences + OSC title sequences for the `stdout` field; capture nothing into `stderr` (merged stream) but keep `stderr: ''`.
- Timeout: after `timeoutMs`, call `term.kill()` and return `exitCode = EXIT_CODES.operationalFailure`, with a redacted note. Timers are cleared on normal exit so no handle leaks.
- Preserve real `exitCode` from `onExit`. Redact stdout before returning using `redact()` from `src/redact.ts`.
- On spawn throw / native error (e.g. code 87): catch, return `exitCode = EXIT_CODES.operationalFailure`, redacted stderr note. Never propagate raw native error text (may contain paths/args).

## 4. Non-goals (explicit)

- No Provider selection, no challenge inspection, no TOTP/Passkey/WebAuthn automation.
- No browser launch, no `npm_config_browser` injection (that belongs to the WebAuthn bridge task).
- No Registry network call attributable to this tool (npm itself may call when the user's command requires it — that is npm's behavior, not the tool's).
- No change to public CLI command catalog, help, or status strings. `exec --` stays `available` with recording default.
- No global/user npm config read or write.
- No change to `NpmExecLauncher` type (`kind: 'pty-stub'; verified: false`) — the real runner is a separate implementation injected as `NpmProcessRunner`.

## 5. Test plan (TDD, RED → GREEN)

- `test/contract/npm-pty-runner-contract.test.ts`: passes strict fake PTY; asserts argv array (no shell), populated env, ANSI stripping, exit-code passthrough, policy-block on unsafe options.
- `test/security/npm-pty-runner-security.test.ts`: secret sentinel in argv/env → policyBlock + zero spawn; env:{} → injected minimal env; empty/unsafe launcher options → refusal; native error text never leaks.
- `test/unit/npm-pty-runner.test.ts`: timeout fires kill + operationalFailure; normal exit clears timer; module importable without node-pty present.
- RED first: all new tests fail against missing module. GREEN after implementation.

## 6. Acceptance criteria

1. `createRealNpmPtyRunner()` returns a `NpmProcessRunner` that spawns through an injected fake PTY with argv array + populated env, no shell.
2. Default CLI path unchanged: `exec --` still uses recording stand-in; no real process from public CLI unless real runner explicitly injected.
3. All safety refusals return `exitCode = policyBlock` (or `operationalFailure` for native errors) with zero spawn and redacted output.
4. Full 11-gate green; no regression in existing 44-command help/docs truth.
5. node-pty added to `package.json` dependencies + `package-lock.json`; install scripts note documented (allowScripts approval required for post-install; prebuilds work without it at module level, but ConPTY DLL deploy needs script — document both).
6. Independent OCR review: 0 Critical/High.

## 7. Truth labels

- This boundary: `Real PTY process boundary (opt-in, local)`.
- Provider auth / WebAuthn / Registry writes: `PENDING` (unchanged).
