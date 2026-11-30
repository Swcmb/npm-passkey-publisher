// SPDX-License-Identifier: GPL-3.0-or-later
# P0 — Repeatable Delivery Baseline (CI) Specification

> Status: REVISED after independent review round 1 (FAIL → this revision)
> Date: 2026-11-29
> Scope: GitHub Actions CI + integration-test graceful-skip gating
> Authority: `Prompt.md` (external writes, evidence tiers, PR #9 protection),
> `docs/roadmap.md` (P0), `docs/feature-status.md` (evidence vocabulary),
> `devnotes/DEVNOTES.md` (env baseline, §8 hygiene, §9 checklist),
> global `open-code-review.md` (Non-DSH → local OCR)

## 1. Goal

Establish a repeatable, fail-closed delivery baseline: a GitHub Actions workflow that
runs the full local quality gate on every push to `main` and every pull request, plus
the integration-test gating required for that workflow to pass on a runner that has
no system-installed Chrome/Edge and no KeePassXC test resources.

This is a **delivery-infrastructure** task. It adds no npm authentication feature,
performs no Registry read/write, and does not change the public CLI.

**Skip visibility is part of the goal**: on a runner without a system browser, the two
real-browser tests are skipped and that absence of real-browser evidence MUST be
recorded in the CI step output / documentation — never presented as full verification.

## 2. Non-goals

- No real npm WebAuthn challenge, Registry write, KeePassXC passkey read, OIDC or Stage
  operation is performed by CI. CI runs only local, offline, injected-boundary tests.
- No `npm publish`, no token, no `registry` mutation, no GitHub release.
- No Linux/macOS compatibility claim: the reference environment is Windows 11 x64 with
  Node v24.22.2 / npm 11.19.1. CI uses a single Linux runner as a **static gate runner**,
  not as a cross-platform evidence source. The compatibility matrix stays unchanged.
- No bundled Chromium download. Project policy: system-installed Chrome or Edge only.
- No change to command names, `runNpmExec` automation flags, or the 44-command registry.

## 3. Verified repository facts (audited before writing this spec)

| Fact | Observation |
| --- | --- |
| Node/npm baseline | Node v24.22.2, npm 11.19.1 measured locally; `playwright` requires `node >=20` |
| Gate scripts | `lint`, `typecheck`, `test:unit`, `test:contract`, `test:integration`, `test:security`, `test:webauthn:contract`, `test:phase-gates`, `test:e2e`, `check:license`, `check:public-hygiene` (11 gates) + `benchmark:doctor` (informational, not a gate) |
| Install | `npm ci` from committed `package-lock.json`. `node-pty@1.1.0` ships a linux-x64 prebuild and its lifecycle scripts run by default under npm. `"allowScripts"` in `package.json` is **NOT** an npm config key and is **not** an approval control — do not describe it as one. |
| `.github/workflows` | Does not exist — greenfield |
| `keepass-real.integration.test.ts` | Already graceful-skips when KDBX/keyfile/CLI absent (`SKIP_OPTION`) — 6 tests affected on a resource-less runner |
| `npm-pty-runner.integration.test.ts` | Already opt-in via `NPM_PASSKEY_REAL_PTY_INTEGRATION=1` + node-pty presence — 1 test skipped by default |
| `webauthn-playwright-real.integration.test.ts` | **Unconditional** — launches `channel: 'msedge'` with no skip gate; fails on a runner without system Edge (2 tests) |
| `check:public-hygiene` | Uses `git ls-files`; rejects `AGENTS.md`, `Prompt.md`, `rules/`, `npm-passkey-publisher-implementation-plan.html`, `.agents/`, `.env*`, `secrets*/`, `credentials*/`, `node_modules/`, `dist/`. These local-only files are currently untracked; a clean checkout is clean. |
| `check:license` | Requires `SPDX-License-Identifier: GPL-3.0-or-later` on `.ts`/`.js`-family source files (`.yml` is NOT checked) |
| Allowlist | `docs/public-file-allowlist.txt` must enumerate every tracked file with no stale entries (`test/unit/public-file-allowlist.test.ts` enforces both directions) |
| Historical counts | DEVNOTES.md:62 forbids copying historical test counts into a current report without rerunning. Any previous count (e.g. `28 tests / 27 pass / 0 fail / 1 skip`) is a Task-9 snapshot, **not** a contract for this task. |

## 4. Contract facts to implement

### 4.1 CI workflow (`ci.yml`)

- Triggers: `push` to `main`, `pull_request` (all branches).
- Single job `gates`, `runs-on: ubuntu-latest`.
- Pin actions to major versions (`actions/checkout@v4`, `actions/setup-node@v4`). No
  third-party actions. `permissions: contents: read` only (least privilege).
- `actions/setup-node@v4` with `node-version: '24.22.2'`, `cache: 'npm'`.
- Steps in order: checkout → setup-node → `npm ci` → 11 gates as separate named steps.
- Every gate is a separate step so failures are attributable; `npm ci` failures fail fast.
- No `continue-on-error`, no matrix, no secrets, no `pull_request_target`.
- **The workflow injects no secrets.** It sets exactly one non-secret env var:
  `NPM_PASSKEY_SKIP_REAL_BROWSER=1` on the `test:integration` step, because
  `ubuntu-latest` images ship Chrome/Edge and we want deterministic, hermetic CI behavior
  (no real browser ceremony on a hosted runner). No secret is ever exposed. The browser
  gates in §4.2 are otherwise for local/hermetic callers only.
- CI skip output must be derived from actual detection reason (§4.2), not a hardcoded
  "no browser" string: with `NPM_PASSKEY_SKIP_REAL_BROWSER=1` the reason is `EXPLICIT_SKIP`.
- The workflow file carries an SPDX comment header (`# SPDX-License-Identifier: GPL-3.0-or-later`),
  noted as documentation only (not enforced by `check:license`).

### 4.2 Integration-test graceful-skip gate

- Add a side-effect-free, synchronous helper that detects a **system-installed** Chrome
  or Edge by existence only (PATH + platform-specific install paths). It must NEVER
  launch a browser, NEVER download, and NEVER return a bundled-Chromium channel/path.
- When both browsers are installed, detection order is deterministic: **`msedge` first**,
  then `chrome` — this preserves the recorded Edge evidence and avoids a false label.
- `webauthn-playwright-real.integration.test.ts` uses the detected channel; test titles
  are generated from the detected channel value (never hardcode `real Edge` when Chrome
  could be selected). When no system browser exists, both tests carry a `skip` reason
  string (matching the `keepass-real` pattern) so `node:test` reports skipped, not failed.
- **Fixed precedence for env switches** (first match wins; no fail-open):
  1. `NPM_PASSKEY_SKIP_REAL_BROWSER=1` → `EXPLICIT_SKIP` (even if a channel override is set)
  2. `NPM_PASSKEY_REAL_BROWSER_CHANNEL` set to a value other than `msedge`/`chrome` → `INVALID_CHANNEL_OVERRIDE`
  3. `NPM_PASSKEY_REAL_BROWSER_CHANNEL` = valid value → **still verify that browser exists**;
     if absent → `NO_SYSTEM_BROWSER` (skip), if present → that channel
  4. no override → auto-detect → `msedge` | `chrome` | `NO_SYSTEM_BROWSER`
- Invariant: `channel === undefined` iff `skipReason !== undefined`. Skip reasons are a
  fixed set (`NO_SYSTEM_BROWSER`, `EXPLICIT_SKIP`, `INVALID_CHANNEL_OVERRIDE`), contain no
  PATH contents or absolute install paths, and never the literal `chromium-1255`.
- **Skip visibility**: CI step output and docs must state explicitly that on this run
  no real-browser evidence was produced (webauthn 2 skipped; keepass 6 skipped; pty 1
  skipped on a resource-less Linux runner). A green CI result is never labeled
  `Real-service verified` or real-browser validated.

### 4.3 Fail-closed and evidence rules

- No detection result ever contains a bundled `chromium` path or channel.
- Invalid channel override → skip reason, never an exception and never a launch attempt.
- Even with a valid override, browser existence is verified before use (§4.2).
- CI passing = `lint/typecheck/unit/contract/security/webauthn-contract/phase-gates/e2e/
  license/public-hygiene green on ubuntu runner + integration suite green with skips`.
  It is NOT `Real-service verified`. No PENDING feature is promoted by this task.
- **Allowlist**: three new tracked files MUST be added to `docs/public-file-allowlist.txt`
  in the same commit: `.github/workflows/ci.yml`, `test/integration/system-browser.ts`,
  `test/unit/system-browser.test.ts`. No stale entries.
- **SPDX**: both new `.ts` files carry `// SPDX-License-Identifier: GPL-3.0-or-later`
  (enforced by `check:license`); the `.yml` header is informational only.

## 5. Interface sketch

```ts
// test/integration/system-browser.ts (helper; test-only)
export type SystemBrowserChannel = 'msedge' | 'chrome';
export type BrowserSkipReason = 'NO_SYSTEM_BROWSER' | 'EXPLICIT_SKIP' | 'INVALID_CHANNEL_OVERRIDE';
export interface SystemBrowserDetection {
  readonly channel: SystemBrowserChannel | undefined;
  readonly skipReason: BrowserSkipReason | undefined;
}
export interface SystemBrowserDeps {
  /** Override platform-specific install roots (used by hermetic RED tests). */
  readonly installRoots?: readonly string[];
  /** Injected existence check; defaults to `existsSync`. Enables host-independent tests. */
  readonly exists?: (candidatePath: string) => boolean;
  /** Injected platform so tests are host-independent; defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform;
}
export function detectSystemBrowser(
  env?: NodeJS.ProcessEnv,
  deps?: SystemBrowserDeps
): SystemBrowserDetection;
```

Notes:
- `channel === undefined` iff `skipReason !== undefined` (single source of truth).
- Precedence as §4.2. Detection is existence-based and side-effect free.
- `msedge` wins when both browsers are present.
- `deps.installRoots` replaces platform defaults; `deps.exists` replaces `existsSync`;
  `deps.platform` replaces `process.platform`. Together they let a RED test simulate
  any host (browserless, msedge-only, chrome-only, win32/linux/darwin) without touching
  the real filesystem, real PATH or runner OS. Unit tests MUST inject all three so
  they pass identically on `ubuntu-latest` and on a Windows host.
- Candidate paths are derived from `env.PATH` entries plus `installRoots`, using
  platform-specific executable names (`msedge.exe`/`chrome.exe` on win32,
  `Microsoft Edge.app/Contents/MacOS/Microsoft Edge` and
  `Google Chrome.app/Contents/MacOS/Google Chrome` on darwin,
  `microsoft-edge`/`google-chrome` on linux). Detection never launches a process.
  `defaultInstallRoots(env, platform)` reads the injected `env`, not global `process.env`.
  PATH splitting and candidate joining both use the TARGET platform's separators
  (`;`/`\` on win32, `:`/`/` elsewhere), never the host's, so injected-platform
  tests stay host-independent even on a Windows runner.

## 6. Test plan (TDD, RED → GREEN)

New unit tests `test/unit/system-browser.test.ts` with an injected env object (all must
pass with a `BrowserSkipReason` fixed enum, never raw strings in assertions that could
hide a wrong value):
- PATH with `msedge.exe` (Windows) → `{ channel: 'msedge', skipReason: undefined }`.
- PATH with only `chrome.exe` → `{ channel: 'chrome', skipReason: undefined }`.
- Both installed → `msedge` (deterministic precedence).
- Empty PATH and no known install paths → `{ channel: undefined, skipReason: 'NO_SYSTEM_BROWSER' }`.
- `NPM_PASSKEY_SKIP_REAL_BROWSER=1` with Edge present → `EXPLICIT_SKIP`.
- Both `NPM_PASSKEY_SKIP_REAL_BROWSER=1` and `NPM_PASSKEY_REAL_BROWSER_CHANNEL=chrome` → `EXPLICIT_SKIP` (precedence).
- `NPM_PASSKEY_REAL_BROWSER_CHANNEL=chromium` → `INVALID_CHANNEL_OVERRIDE` (never bundled).
- `NPM_PASSKEY_REAL_BROWSER_CHANNEL=chrome` with only msedge installed → `NO_SYSTEM_BROWSER` (existence still verified).
- `NPM_PASSKEY_REAL_BROWSER_CHANNEL=chrome` with chrome installed → `chrome`.
- With injected `platform: 'linux'`, candidates use `microsoft-edge`/`google-chrome`;
  with `platform: 'darwin'`, candidates use the `.app/Contents/MacOS` bundle paths.
- Every existence-dependent case MUST assert the injected `exists` was actually
  consulted (call count > 0); short-circuit cases (`EXPLICIT_SKIP`, invalid override)
  MUST assert it was never consulted. No case may pass on an empty candidate set.
- Invariant: no result contains a bundled path or `chromium-1255`.

Integration gate RED test (proves the skip exists before GREEN):
- The helper is tested directly with a **non-empty** injected `installRoots`, a sanitized
  env and an injected `exists` that reports no candidate present, to assert
  `NO_SYSTEM_BROWSER` — proving the helper actually consulted candidates rather than
  passing on an empty candidate set (a no-op test). It never touches the real PATH.
- End-to-end gate proof: run a single integration file in a child process with
  `NPM_PASSKEY_SKIP_REAL_BROWSER=1` via
  `spawnSync(process.execPath, ['--import', 'tsx', '--test', '<single-integration-file>'], { env: { ...cleanEnv, NPM_PASSKEY_SKIP_REAL_BROWSER: '1' } })`
  and assert the TAP output contains the reason annotation `# EXPLICIT_SKIP` for the
  two webauthn tests and exit code 0.
  (Do not rely on the `test:unit` glob recursively pulling integration files.)

Both new `.ts` files carry SPDX headers. No historical test count is used as a contract;
after implementation the full gate is rerun and the **actual** counts are recorded.

## 7. Full gate (must be green at completion)

`lint`, `typecheck`, `test:unit`, `test:contract`, `test:integration`, `test:security`,
`test:webauthn:contract`, `test:phase-gates`, `test:e2e`, `check:license`,
`check:public-hygiene` — 11 pass / 0 fail on the reference host. Because Edge 158 is
installed there, the two real-browser tests (currently Edge) must actually execute
(assert TAP has no `# SKIP` for them); record the real counts. On the CI Linux runner
with `NPM_PASSKEY_SKIP_REAL_BROWSER=1`, the expected skips are webauthn 2
(`EXPLICIT_SKIP`) + keepass 6 + pty 1 (≥9) and are documented as such.

## 8. Proposed resolutions, pending independent review

- `benchmark:doctor` is informational, not a gate.
- No coverage-artifact upload; no cron schedule; no secrets.
- push/PR triggers only.

## 9. Definition of done

- Workflow file exists, valid YAML, least-privilege, pinned actions, 11 gates, no secrets;
  the only env var is the non-secret `NPM_PASSKEY_SKIP_REAL_BROWSER=1` on the integration
  step (per §4.1).
- Graceful-skip gate implemented + unit-tested; real-Edge tests still run on this host;
  skips are visible in CI output and docs.
- Three new tracked files added to allowlist; both new `.ts` files SPDX-tagged.
- `docs/feature-status.md`, `devnotes/DEVNOTES.md`, `PLAN.md` truthfully updated;
  `.superpowers/sdd/progress.md` updated if present (it is a gitignored local ledger;
  absence is not a blocker). No PENDING feature promoted.
- Full 11-gate green; OCR PASS per global `open-code-review.md`: this session is Non-DSH,
  so first probe runtime/mode, then use the local `ocr` CLI in Delegation Mode by default
  (Native Mode only if the user explicitly requests it and `ocr llm test` passes). A
  fresh-eyes agent performed the independent spec review. Coverage must be verified.
- **External writes require authorization**: the user's current instruction
  ("继续推进全部 持续推进不要再问我了", this chat session, 2026-11-29) grants a standing
  authorization for this task's commit/push/new-PR. Treat it as authorization for THIS
  task only; do not use it to merge/close/modify PR #9 or stacked PRs #10–#16, and do not
  expand scope to Registry writes.
- **Hard precondition before any commit**: the current HEAD branch
  (`agent/task-9-playwright-real-webauthn`) is the head of protected PR #16. `origin/main`
  is at `a841b70` (PR #8 merge) and contains **no** Task 1–9 code (no node-pty, playwright,
  webauthn/keepass/pty/broker files); branching from main would give a CI that guards an
  empty baseline and where the file to gate does not exist. The correct stacked-PR move,
  consistent with PR #15/#16, is:
  `git fetch origin` → `git switch -c ci-baseline origin/agent/task-9-playwright-real-webauthn`
  → verify `git branch --show-current` is NOT in the headRefName set of PRs #10–#16.
  The new PR's base is the task-9 branch (stacked), NOT PR #16's own head branch, so PR #16
  is untouched. Record commit SHA, push status, PR number.
