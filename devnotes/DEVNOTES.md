# Developer notes — npm-passkey-publisher

> Maintainer handover notes. This file is tracked in the public repository; do not put credentials, personal data, local absolute paths, or private agent instructions here.
>
> Review snapshot: 2026-11-30. Repository: https://github.com/Swcmb/npm-passkey-publisher. Default branch: main.

## 1. Project state

The project is an experimental local-first CLI scaffold. The **default** public CLI exposes local configuration, inspection, planning and recording workflows and performs **no** authenticated npm Registry write. The **only** route that writes to the Registry is the opt-in `auth challenge -- <npm args...>` manual-passkey gate; read-only Stage/Registry reads run behind `NPM_PASSKEY_REAL_STAGE=1`.

Keep these terms distinct:

- **Available**: wired at the local or recording boundary documented in README.
- **Contract-tested**: verified using injected boundaries, fakes or fixtures.
- **Real-service verified**: actually observed against npm, KeePassXC, a browser, the Registry or GitHub.
- **Pending**: real-service evidence has not been collected.

Do not promote a feature to real-service verified because a mock, contract test, static YAML check or recording boundary passed.

## 2. Local development

### Reference environment

| Component | Recorded value | Status |
| --- | --- | --- |
| OS | Windows 11, win32 10.0.26100, x64 | Measured reference environment |
| Node.js | v24.22.2 | Measured |
| npm | v11.19.1 | Measured |
| KeePassXC CLI | 2.8.0 (measured) | Integration-tested: real keyfile-only read against an isolated local KDBX; password-bearing path not verified |
| Playwright | v1.65.1 built-in dependency, dynamically imported and opt-in; system-installed Chrome or Edge only (no bundled Chromium) | Integration-tested (real Microsoft Edge 158) |
| Browser WebAuthn | Real headless ceremony via system-installed Edge + Playwright Credentials: real `navigator.credentials.get()` ECDSA P-256 assertion produced and crypto-verified (Task 9, Integration-tested); RP page faked offline via `page.route()` | Integration-tested (real Edge + real browser assertion); real npm-origin automated challenge still PENDING/manual |
| npm Registry | Real writes exercised only through the manual `auth challenge --` gate | REAL_SERVICE_VERIFIED (2026-11-30): Stage publish wrote a real `0.0.0-stage` placeholder; passkey-approved `stage approve` published `0.1.1` with Registry read-back (version + dist-tag + byte-identical integrity) |
| GitHub OIDC | Generated template executed end to end on a GitHub-hosted runner through native npm OIDC | REAL_SERVICE_VERIFIED (2026-11-30): run `46377122358`, all 7 steps success, signed provenance, staged `0.1.1` read back |
| CI | `.github/workflows/ci.yml` runs the 11-gate chain on push:main + PR (least privilege, pinned actions, no secrets) across `ubuntu-latest` + `windows-latest`; hosted runners skip the two real-browser webauthn tests via `NPM_PASSKEY_SKIP_REAL_BROWSER=1` (`EXPLICIT_SKIP`) | Static gate only, NOT real-service evidence. Latest run `46420082645` (#33, commit `ad7ef11`) green on both OS legs; earlier green runs `46412091212` (#32, `ba11c63`), `46394519117` (#31, `3fde595`), `46286732474` (PR #18), `46286784595` (PR #17), `46288869713` (PR #19) |

Only the measured Windows/Node/npm combination is currently recorded as tested. Treat other versions and operating systems as unverified.

### Install and run

    npm ci
    npm run cli -- --help
    npm run cli -- doctor
    npm run cli -- config validate
    npm run cli -- status

The package defines a `bin` at `./dist/cli.js` with a `files` allowlist and `build`/`prepack` scripts; `npm pack`, local install and global install produce a runnable `npm-passkey-publisher` binary. It stays `private: true`, so a public release remains a user-authorized gate. From a checkout, `npm run cli -- ...` runs the TS source directly.

### Test and quality commands

    npm run lint
    npm run typecheck
    npm run test:unit
    npm run test:contract
    npm run test:integration
    npm run test:security
    npm run test:webauthn:contract
    npm run test:phase-gates
    npm run test:e2e
    npm run check:license
    npm run check:public-hygiene
    npm run benchmark:doctor

Run the relevant targeted suite while iterating, then the complete list before a milestone is declared complete. Record actual output and environment; do not copy historical test counts into a current report without rerunning.

## 3. Runtime configuration

Only document variable names and purpose. Never put values containing secrets into this file.

| Variable | Purpose | Required |
| --- | --- | --- |
| NPM_PASSKEY_CONFIG_PATH | Overrides the local non-secret configuration path | No |
| NPM_PASSKEY_STATE_FILE | Selects the local scheduler SQLite state file used by status/verify paths | Only when using a custom state file |
| NPM_PASSKEY_BATCH_APPROVAL | Supplies a serialized approval input to the public batch-run edge; validation and policy gates still apply | No |
| NPM_PASSKEY_SKIP_REAL_BROWSER | Set to `1` to opt out of the real-browser WebAuthn ceremony in `test:integration` (hermetic CI gate); reports `EXPLICIT_SKIP` and never launches a browser | No |
| NPM_PASSKEY_REAL_BROWSER_CHANNEL | Pins the real-browser channel to `msedge` or `chrome`; existence is still verified, invalid values fail closed with `INVALID_CHANNEL_OVERRIDE` | No |
| NPM_PASSKEY_DOCTOR_PROBE_MODE | Set to `local` to enable bounded local version probes (Node/npm/KeePassXC CLI/system browser/Git); any other value fails closed to the offline snapshot | No |
| NPM_PASSKEY_DOCTOR_NETWORK_PROBE | Set to `1` to request a Registry identity probe; no network call is made — `npmWhoami` becomes `BLOCKED_BY_POLICY` with a fixed reason | No |
| NPM_PASSKEY_REAL_DOCTOR_PROBES | Set to `1` to run the opt-in `test:integration` real-local-host probe gate `P1-doctor-probe-local`; skipped by default | No |

The managed child-process policy in src/npm-exec.ts uses a fixed environment allowlist. Do not broaden it casually. Do not pass secrets through command-line arguments, environment variables, process output or persisted run state.

## 4. Architecture map

| Area | Main files | Current boundary |
| --- | --- | --- |
| CLI entry and routing | src/cli.ts, src/commands.ts | Real local CLI; command effects are explicitly described in the registry |
| Configuration | src/config.ts | Local JSON validation and setup |
| Environment | src/doctor.ts, src/doctor-probes.ts, src/doctor-edge.ts | Local snapshot by default; opt-in bounded real version probes isolated in `doctor-probes.ts` and injected via `doctor-edge.ts` |
| Authentication | src/auth.ts, src/challenge-router.ts, src/auth-edge.ts, src/auth-broker.ts | Static provider inventory, local self-test, plus a real KeePassXC→RFC 6238 TOTP code provider (contract-tested; live npm 2FA PENDING) |
| KeePassXC | src/keepass-adapter.ts, src/keepass-real-cli.ts | Injected read-only contract plus keyfile-only real local CLI/KDBX read; TOTP seed read remains contract-only assumption |
| WebAuthn | src/webauthn-bridge.ts, src/webauthn-headless-poc.ts, src/webauthn-playwright-real.ts | Validation contract + injected headless PoC boundary (launcher URL parsing, EOTP `authUrl`/`doneUrl` observation, passkey PEM→base64url adaptation, async manual-confirm gate) + real system-browser factory (Chrome/Edge, no bundled Chromium; Playwright Credentials seed/install/navigate/close); real Edge WebAuthn assertion Integration-tested, real npm challenge PENDING |
| npm execution | src/npm-exec.ts, src/exec-edge.ts, src/npm-pty-runner.ts, src/npm-pty-stream.ts, src/npm-otp-injection.ts, src/real-challenge.ts | `exec --` route is a recording runner by default; opt-in real PTY runner for read-only shapes; the `auth challenge --` route runs real npm under a real PTY (see Authentication); OTP-injection bridge is injected-only |
| Scan/preflight | src/scan.ts, src/preflight.ts, src/candidate.ts | Pure logic over injected local/Registry boundaries |
| Batch | src/manifest.ts, src/scheduler.ts, src/scheduler-store.ts, src/scheduler-edge.ts, src/batch-executor.ts, src/registry-read-boundary.ts, src/write-path-router.ts, src/human-gated-executor.ts | Planner and durable local state; opt-in `NPM_PASSKEY_BATCH_EXEC=1` executes cataloged read-only shapes only; opt-in `NPM_PASSKEY_BATCH_RECONCILE=1` adds a real **read-only** Registry read-back for `resume` (version/dist-tag/integrity SRI); opt-in `NPM_PASSKEY_BATCH_WRITE=1` + `NPM_PASSKEY_REAL_CHALLENGE=1` adds a structural write router to the programmatic human-gated executor; argv comes only from an explicit `NPM_PASSKEY_WRITE_APPROVAL` document (`src/write-argv-approval.ts`, exact argv bound to operation/catalog/package). Catalog write shapes stay `unsupported`, so zero writes execute; no Registry write or write-reconciliation. Hermetic full-chain test: `test/integration/write-path-full-chain.integration.test.ts`; live one-package runbook: `devnotes/P1-real-service-runbook.md` |
| Publish/Stage | src/stage-workflow.ts, src/publish-edge.ts, src/stage-edge.ts, src/stage-cli-adapter.ts | Pure workflows + recording/trapping default; real read paths (`NPM_PASSKEY_REAL_STAGE=1`) and a programmatic Stage write adapter (not public); writes reach the Registry only via `auth challenge --` |
| Trust/OIDC | src/trust-workflow.ts, src/trust-edge.ts, src/oidc-workflow.ts, src/workflow-edge.ts, src/workflow-writer.ts | Recording Trust boundary by default (real Trust creation via `auth challenge --`); YAML generation + 9 static checks + bounded real file writer |
| Status | src/status-workflow.ts, src/status-edge.ts | Read-only local status and verification; no live Registry gate by default |

The design separates workflow logic from external adapters. Preserve that seam when adding a real integration: inject a narrowly scoped adapter, test it independently, and keep the public default fail-closed until its real evidence is reviewed.

## 5. Current capability truth

- The visible CLI registry contains 47 command shapes; README is synchronized by test/contract/docs-truth.test.ts.
- Hidden compatibility aliases are not part of canonical help.
- The managed npm catalog contains 23 entries / 24 exact shapes: three supported and 20 unsupported. Supported means contract-tested argument shape, not a live npm invocation.
- auth list displays provider types; it does not inspect or export stored credentials.
- auth test tests local classification and routing; it does not authenticate.
- The TOTP provider (`src/auth-broker.ts`) computes a real RFC 6238 code from a KeePassXC seed reached through the injected read-only adapter. It is fail-closed without `verifiedTotp`, and the adapter's own `verifiedOperations.totp` gate is a second independent guard. RFC 6238 Appendix B vectors and secret-hygiene are tested; a real CLI TOTP read and a live npm 2FA challenge are PENDING.
- The injected PTY OTP-injection bridge (`src/npm-otp-injection.ts`) detects an npm-style OTP prompt with two independent gates (worker regex + injected main-thread detector), reads one code from the injected broker source on the main thread, and writes it once to PTY stdin via `term.write()` for npm's own `otplease()` to validate. The exact code is scrubbed from echoed stdout and the code area is zeroed on DONE/ERROR/timeout. Contract/unit/security tested with an injected fake worker; a live npm 2FA challenge, exact npm prompt text and `term.write()` remain contract-only assumptions and PENDING.
- Scope fact (verified from npm/cli and npm/npm-profile source): a real npm account that has registered a passkey/security key uses a Web OTP challenge — the EOTP body carries `authUrl` and `doneUrl`, npm's `webAuthOpener` opens `authUrl` and polls `doneUrl` for a `token`, then retries the original command with it as `otp`. It is NOT a six-digit TOTP. Therefore the TOTP provider and the PTY OTP-injection bridge cannot satisfy that account's live publish 2FA; do not wire them into a passkey-only path.
- The WebAuthn headless PoC (`src/webauthn-headless-poc.ts`) is a standalone injectable boundary: it parses the shell-appended launcher URL against a strict npm-origin allowlist, observes an EOTP `authUrl`/`doneUrl` pair without reimplementing npm's polling, adapts KeePassXC passkey PEM into a Playwright Credentials seed in memory (deriving SPKI from the private key), and orchestrates an injected headless browser behind an async timeout-bounded manual-confirm gate. Fail-closed on origin/RP ID/freshness/replay/enablement; fixed-enum reasons never echo input; replay `add()` is synchronous before the first `await`. Contract/unit/security tested with fakes only.
- Task 9 real factory (`src/webauthn-playwright-real.ts`) implements that injected boundary with a **system-installed** Chrome or Edge — this project deliberately does NOT use Playwright's bundled Chromium. Playwright is a built-in dependency imported dynamically; the factory is opt-in and there is no public CLI wiring. Integration-tested on Microsoft Edge 158: a real Playwright Credentials virtual authenticator answers `navigator.credentials.get()` with a real ECDSA P-256 signature that is verified with `node:crypto` against the seeded SPKI key, and `runHeadlessCeremony` reaches `contract-passed` with the real browser. The relying-party page is faked offline via `page.route()`; a real npm `authUrl`/`doneUrl` challenge, real KeePassXC passkey read and public CLI opt-in remain PENDING/BLOCKED.
- exec -- uses a recording runner at the public boundary.
- batch plan validates and hashes a manifest. batch run creates a local record; no remote operation executor is exposed.
- resume reports reconciliation; it does not replay unknown operations.
- publish, stage and trust routes use recording/trapping boundaries by default. Real Registry writes happen only through `auth challenge --` (real Stage publish/approve, Trusted Publisher create, all REAL_SERVICE_VERIFIED 2026-11-30); read-only `stage list/inspect/download` run real behind `NPM_PASSKEY_REAL_STAGE=1`. Unattended (no-human-confirmation) automation stays fail-closed.
- workflow generate returns a YAML template; it does not write the file or run GitHub Actions.
- `.github/workflows/ci.yml` runs the 11-gate chain on push:main/feat/** + PR across `ubuntu-latest` and `windows-latest` (Node 24.22.2). It is a static gate runner: no secrets, no registry writes, and the two real-browser webauthn tests are **configured** to skip on every hosted runner (`NPM_PASSKEY_SKIP_REAL_BROWSER=1` → `EXPLICIT_SKIP`). Detection (`test/integration/system-browser.ts`) reports only system-installed Chrome/Edge, never bundled Chromium. Latest: run `46420082645` (#33, commit `ad7ef11`) green on both OS legs — this run covers the P0 read-only Registry reconciliation commits. Earlier green runs `46412091212` (#32, `ba11c63`), `46394519117` (#31, `3fde595`), `46286732474` (PR #18), `46286784595` (PR #17), `46288869713` (PR #19). This is static-gate evidence only, NOT real-service verification; real Registry/OIDC CI gates remain PENDING.
- package.json is marked private but DOES expose a `bin` (`npm-passkey-publisher` → `./dist/cli.js`) with a `files` allowlist; `npm pack`/local/global install produce a runnable binary. Public release is the user-authorized gate.

For exact command arguments and user-facing effects, read npm run cli -- --help and keep README's command tables synchronized.

## 6. Engineering priorities

Recommended dependency order:

1. **Real process boundary:** implement a native npm adapter that preserves TTY/PTY or ConPTY behavior, isolates npm config, handles signals and redacts output.
2. **KeePassXC integration:** validate a real disposable KDBX database and a supported credential access path. Do not treat protected-attribute inspection as a stable public Passkey API.
3. **WebAuthn feasibility:** add the smallest possible headless-browser PoC and complete a real npm challenge with a disposable account. Keep automation disabled until this passes.
4. **One authenticated read-only npm operation:** prove the process, session and challenge route end to end before adding writes.
5. **Registry adapters:** implement Stage/Trust read paths first, then carefully gated writes with observed postconditions and digest read-back.
6. **Batch executor:** connect operations to the scheduler only after individual adapters have reliable idempotency and reconciliation semantics.
7. **OIDC:** write a reviewed workflow file to an explicit path, then validate a real GitHub-hosted Stage-only run.
8. **Release engineering:** decide npm publication policy, add bin, package artifact checks, CI, install/upgrade tests and release automation.
9. **Coverage:** add unsupported npm command families only when upstream behavior and risk are documented.

The first end-to-end authenticated read-only operation is the best next milestone. It proves the riskiest shared dependency chain with minimal Registry impact.

## 7. Safety decisions

| Decision | Current rule |
| --- | --- |
| Unknown challenge | Fail closed; no implicit provider fallback |
| Passkey | Automation stays disabled **by design** — the human KeePassXC confirmation is the safety boundary. The tool's own `auth challenge --` route is real/verified (2026-11-30). npm passkey-only accounts use a Web OTP (`authUrl`/`doneUrl`) challenge, not TOTP |
| WebAuthn headless PoC | Standalone injected boundary only; strict npm-origin allowlist (contract-only assumption), rpId `www.npmjs.com` enforced on authUrl, async manual gate with soft timeout, cleanup error overrides primary, fixed-enum reasons never echo URL/PEM/key; no public CLI wiring |
| Real headless WebAuthn factory | System-installed Chrome/Edge only (no bundled Chromium); Playwright built-in + dynamically imported + opt-in; real Edge WebAuthn assertion Integration-tested with offline RP page; real npm challenge and public CLI wiring PENDING |
| KeePassXC | Keyfile-only read-only real CLI/KDBX read is integration-tested; TOTP seed read is a contract-only assumption; TOTP provider fails closed without explicit `verifiedTotp` plus the adapter's own `totp` gate |
| TOTP provider | Real RFC 6238 code computation is contract/unit/security-tested; no seed or code in argv/env/logs/results except `TotpCodeResult.code`; live npm 2FA response is PENDING |
| npm process | Public CLI still uses the recording edge; an opt-in real PTY runner exists as a programmatic `NpmProcessRunner` (worker + Atomics, TTY/no-shell/env-allowlist/timeout/redact), not a public default |
| OTP injection bridge | Standalone injected boundary (not reachable from `runNpmExec`): two independent gates before a single `term.write(code + '\r')`, one-shot injection, exact code scrubbed from echoed stdout, code area zeroed on DONE/ERROR/timeout; explicit `authAutomation` + `challengeInspection` opt-in with `providerSelection` false; never validates the code itself — npm does |
| Publish | Real Registry writes only through the opt-in `auth challenge --` manual-passkey gate; the default public CLI traps writes (REAL_SERVICE_VERIFIED 2026-11-30 for the manual route) |
| Stage | Real Stage publish/approve through `auth challenge --` (REAL_SERVICE_VERIFIED 2026-11-30, Registry read-back matched); read-only `stage list/inspect/download` real behind `NPM_PASSKEY_REAL_STAGE=1`; a non-interactive public-CLI write adapter is not wired |
| Trust | Stage-only policy; real Trusted-Publisher creation through `auth challenge -- trust github …` (REAL_SERVICE_VERIFIED 2026-11-30); recording boundary otherwise; no programmatic revoke |
| OIDC | Least-privilege YAML generation (9 static checks incl. `yamlSafety`) plus a bounded writer; real GitHub-hosted OIDC stage publish REAL_SERVICE_VERIFIED 2026-11-30 (run `46377122358`) |
| Batch recovery | Reconcile first; never blindly retry unknown or non-repeatable operations |
| Secrets | Never persist passwords, private keys, OTPs, npm tokens, assertions, cookies or OIDC tokens |

Keep destructive actions (unpublish, Stage reject, token revoke, owner removal, Trust revoke) behind independent, exact-scope confirmation when those operations are eventually implemented.

## 8. Documentation and repository hygiene

- README.md is the public product overview, setup guide, compatibility record and command matrix.
- docs/phase-gates.md is the delivery evidence ledger. Update it when a gate changes; do not infer a pass from a contract test.
- docs/public-file-allowlist.txt must enumerate every tracked file and contain no stale entries. test/unit/public-file-allowlist.test.ts enforces both directions.
- docs/source-notice-template.txt is the GPL source-header template.
- devnotes/DEVNOTES.md is a public, repository-tracked maintainer handover note. Keep it free of private local context.
- The source file license check requires SPDX-License-Identifier: GPL-3.0-or-later.
- Public hygiene checks must pass before a commit or release.

The allowlist and source-notice template are policy artifacts, not narrative documentation; update them only when the tracked-file set or license policy actually changes.

## 9. Handover checklist

- [ ] Re-run all test suites and record current results.
- [ ] Complete an independent review of the current repository state.
- [ ] Implement and test a real KeePassXC adapter on a disposable database.
- [x] Complete the real npm WebAuthn gate before enabling Passkey automation. **Done 2026-11-30** on `dsh-session-json-exporter@1.0.0`: a real `npm stage approve` under a real ConPTY emitted `https://www.npmjs.com/auth/cli/<uuid>`, system Edge opened it, a real KeePassXC passkey confirmed in the desktop app, approve exited 0, and Registry read-back matched version + `latest` dist-tag + tarball integrity. The RP ID contract was corrected to `www.npmjs.com` (the real value). Passkey automation in **this tool's** CLI route stays fail-closed and is still not wired.
- [x] Implement a real npm PTY process boundary (opt-in `createRealNpmPtyRunner`; worker + Atomics; TTY/no-shell/env-allowlist/timeout/redact; real local `npm --version` PTY test passes under `NPM_PASSKEY_REAL_PTY_INTEGRATION=1`). Public CLI default remains the recording edge.
- [x] Implement a real KeePassXC→RFC 6238 TOTP code provider (`src/auth-broker.ts`) with dual fail-closed gates and secret hygiene; RFC 6238 vectors and contract/security tests pass. Real-cli TOTP read and live npm 2FA remain PENDING.
- [x] Implement an injected PTY OTP-injection bridge (`src/npm-otp-injection.ts`): two-gate prompt detection, one-shot broker code write to PTY stdin, echoed-code scrub and fail-closed policy; contract/unit/security tested with an injected fake worker. Live npm 2FA ceremony, exact npm prompt text and `term.write()` remain contract-only assumptions and PENDING.
- [x] Implement an injected WebAuthn headless PoC boundary (`src/webauthn-headless-poc.ts`): launcher URL allowlist, EOTP `authUrl`/`doneUrl` observation, passkey PEM→base64url adaptation, async manual gate and injected browser orchestration; contract/unit/security tested with fakes. Real browser ceremony is covered by the Task 9 factory below; real npm WebAuthn challenge and real passkey read remain PENDING/BLOCKED; no public CLI wiring.
- [x] Implement a real headless WebAuthn factory (`src/webauthn-playwright-real.ts`) with Playwright v1.65.1 built in: system-installed Chrome or Edge only (no bundled Chromium), dynamically imported and opt-in; real Microsoft Edge 158 + Playwright Credentials virtual authenticator produces a crypto-verified ECDSA P-256 assertion and `runHeadlessCeremony` reaches `contract-passed` (Integration-tested, offline RP page via `page.route()`). Real npm WebAuthn challenge, real KeePassXC passkey read and public CLI wiring remain PENDING/BLOCKED.
- [ ] Implement one authenticated read-only npm operation.
- [x] Add real Registry read-back before Stage/Trust write support. **Done 2026-11-30**: `npm view <pkg> version`, `dist-tags --json` and `dist.integrity` were compared against the approved shasum/integrity after a real passkey-approved publish. The read-back was performed manually against the live Registry; wiring it into the tool's adapter route is still pending.
- [x] Add GitHub Actions CI (`.github/workflows/ci.yml`): 11-gate chain on push:main + PR, least-privilege `contents: read`, pinned actions, no secrets, no registry writes; hosted runners are **configured** to skip the two real-browser webauthn tests (`NPM_PASSKEY_SKIP_REAL_BROWSER=1` → `EXPLICIT_SKIP`) via an existence-only system-browser detector that never selects bundled Chromium. Hosted behavior is now observed green on both OS legs (latest run `46420082645`, commit `ad7ef11`; earlier `46412091212`, `46394519117`). Contract-only static gate, not real-service evidence.
- [x] Decide and implement npm package distribution (`bin`=`./dist/cli.js`, `files`=dist+README+LICENSE, `build`/`prepack` + `tsconfig.build.json`; `npm pack`/local/global install produce a runnable bin). Package stays `private: true`; public release is a user-authorized gate.
- [x] Implement a bounded Stage/Registry adapter (`src/stage-cli-adapter.ts`): real `npm stage publish/list/view/approve/reject` + `npm view` over an injected `NpmProcessRunner`, fail-closed output parsing, `allowWrites` + disposable-package allowlist for writes, no-overwrite default. Programmatic seam only; real npm stage CLI/Registry read-back and public CLI route remain PENDING.
- [x] Implement a bounded OIDC workflow writer (`src/workflow-writer.ts`): persists the checked template only to a single safe `.github/workflows/*.yml` path behind `NPM_PASSKEY_WORKFLOW_WRITE=1` + `NPM_PASSKEY_WORKFLOW_PATH`, re-checks policy before write, no-overwrite default; real OIDC publish stays PENDING/manual.
- [x] Wire the bounded Stage adapter into the public CLI for READ-ONLY paths behind `NPM_PASSKEY_REAL_STAGE=1` (`stage list`/`stage inspect` run real `npm stage list/view --json` via the PTY runner with `allowWrites:false`; approve/reject stay recording-only + trapping). **Done 2026-11-30**: real `NPM_PASSKEY_REAL_STAGE=1 node dist/cli.js stage list` → `state=LISTED executionMode=real-local`, clean stderr; nonexistent id → honest `FAILED` exit 1. 11-gate green; OCR delegate 0 findings. Writes still require `auth challenge --`.
- [x] Implement a bounded read-only batch executor (`src/batch-executor.ts`) wired through `NPM_PASSKEY_BATCH_EXEC=1`: only cataloged read-only shapes execute; writes stay policy-blocked, `writes=0`/`manualGate=PENDING`.
- [x] Add a structural write-path router (`src/write-path-router.ts`) + human-gated write executor (`src/human-gated-executor.ts`): `NPM_PASSKEY_BATCH_WRITE=1` + `NPM_PASSKEY_REAL_CHALLENGE=1` gate writes to a real-challenge executor with a human passkey confirmation; argv comes only from `NPM_PASSKEY_WRITE_APPROVAL` so it stays at zero real writes from the CLI.
- [x] Define the argv-authorization model (`src/write-argv-approval.ts`): an operator-supplied `NPM_PASSKEY_WRITE_APPROVAL` document binds exact argv to operation/catalog/package, rejects secrets/newlines/mismatches, and is the only argv source the CLI injects. Hermetic full-chain test in `test/integration/write-path-full-chain.integration.test.ts` proves approval binding, no-replay reconciliation and digest-mismatch quarantine. NEXT: drive an isolated disposable-package run per `devnotes/P1-real-service-runbook.md` — requires real npm credentials and a human at the KeePassXC passkey prompt. UIA remains frozen; never weaken the in-loop human confirmation.
- [x] Implement a real **read-only** Registry read-back boundary (`src/registry-read-boundary.ts`) wired through `NPM_PASSKEY_BATCH_RECONCILE=1` into the public `resume` path: reads `npm view <pkg> dist-tags` + `dist.integrity` (SRI) and resolves an `UNKNOWN_OUTCOME` to not-applied / applied-verified / applied-digest-mismatch, degrading to registry-unavailable on any failure. Only catalog `registry-reads` shapes are read; **no Registry write path** is opened. Exact `sha256:` digest identity still needs a tarball-download digest reader (npm metadata exposes only sha512 SRI), so a cross-algorithm approval is reported unavailable rather than guessed.
- [x] Exercise the generated OIDC workflow end to end on a real GitHub-hosted runner and fix what only a real run could reveal. **Done 2026-11-30**: pushed the generated workflow to `Swcmb/npm-passkey-publisher-test`; two real defects fixed — (1) `--browser=false` was **prepended** in `src/npm-pty-stream.ts`, and because `npm trust github` declares `positionals = 1` npm rejected the real package name as "Unknown positional argument" (now appended); (2) the generated step name contained a second `": "`, which makes a plain YAML scalar a nested mapping, so GitHub reported a workflow-file error with **0 jobs** while all 8 static checks passed (now parenthesised, plus a new fail-closed `checkYamlSafety` 9th check). After the fix run `46370837956` executed for 12s with both pinned-action steps `success`; the stage step failed with `ENEEDAUTH` because the registry has **no Trusted Publisher** for the package — that record and its npmjs.com WebAuthn confirmation remain `BLOCKED_BY_USER_AUTHORIZATION`.
- [x] Run the generated OIDC workflow through a real unattended publish. **Done 2026-11-30**: the Trusted Publisher was created by this tool's own `auth challenge -- trust github …` (`state=COMPLETED`, npm: `Trust configuration created successfully`, id `fd179543-dcfc-496e-843c-d56d7998105b`), after which run `46377122358` completed with all 7 steps `success` through native npm OIDC (no `NPM_TOKEN`), signed provenance in the sigstore log, and `npm-passkey-publisher-test@0.1.1` staged as `81aff3ba-…`, then read back by this tool's `NPM_PASSKEY_REAL_STAGE=1 stage list/inspect`. Also verified `auth challenge -- stage publish` really writes to the Registry (`0.0.0-stage` placeholder appeared). Two platform limits recorded, not code gaps: provenance requires a **public** source repo (`E422`), and a staged version still needs `npm stage approve` (passkey) to be published. Local trap: `publishConfig.provenance: true` fails with `EUSAGE Automatic provenance generation not supported for provider: null`.
- [x] Update README and phase gates whenever command status or external evidence changes. Updated 2026-11-30 for the real passkey publish + Registry read-back and the `www.npmjs.com` RP ID correction.

Do not mark a checklist item complete without the corresponding command output, test record, commit, or real-service evidence.
