# Production Implementation Specification — npm-passkey-publisher

> Status: Draft for independent review. Snapshot 2026-11-29, branch `feat/production-integration`.
> Source of truth: this repository's source and tests. Upstream facts are cited by URL.
> Terminology: "contract" = injected fake/recording boundary; "real" = observed against the actual external system. A contract pass never promotes a real gate.

## 1. Goal and scope

Turn the existing local-first CLI prototype into a CLI-first npm authentication broker and release orchestrator that a user can run against a real, supported environment. The public entry point stays `npm-passkey`; no GUI for normal operation; no long-lived bypass-2FA token; npm native CLI remains the only Registry write path.

In scope (this specification governs): environment detection (Phase 1), real npm child-process boundary (Phase 3), command catalog expansion (Phase 4), batch execution + reconciliation (Phase 4), Stage-first publish (Phase 5), Trusted Publisher + OIDC (Phase 6), distribution/CI (Phase 7).

Out of scope for MVP: headless automated Passkey signing against a real npm WebAuthn challenge (Phase 2 remains BLOCKED — see §6.2 and the explicit user decision to accept manual confirmation), and direct-first publish as the default path.

## 2. Evidence vocabulary (hard)

| Label | Meaning |
|---|---|
| Implemented locally | Pure logic runs in this checkout without an external service. |
| Contract-tested | Injected fake/recording/trapping boundary verifies the contract only. |
| Integration-tested | Real local process, KDBX, SQLite, or CLI subprocess observed. |
| Real-service verified | Observed against the real npm Registry / authenticator / GitHub, with source and timestamp. |
| PENDING / BLOCKED | Required evidence not collected / prerequisite absent. Not a pass. |
| Unsupported | Exact argument shape rejected, no side effects. |

Promotion rule: no label may be upgraded by changing a status string, a fake, or a recording boundary. Only a real gate with cited evidence upgrades a label.

## 3. Current behavior (as-built, verified 2026-11-29)

Baseline evidence (2026-11-29 snapshot): `npm ci`, lint, typecheck, all 7 test suites (343 unit / 180 contract / 19 integration / 162 security / 9 webauthn-contract / 4 phase-gates / 47 e2e = 764 tests, 0 fail), `check:license`, `check:public-hygiene` all pass on Node 24.22.2 / npm 11.19.1. Test counts are a dated snapshot; the authoritative result is the current command output, not these numbers.

| Capability | Current behavior | Boundary |
|---|---|---|
| CLI registry/help | 50 specs: 44 visible (26 available, 3 planned, 15 unsupported) + 6 hidden aliases. `planned`/`unsupported` return exit 4 with no side effects. | Real local routing |
| setup / config validate | Writes validated non-secret JSON; pure validation. | Real local |
| doctor | Builds offline snapshot from supplied observations; **no external probes**. | Contract |
| status / verify | Reads SQLite via `node:sqlite`, reports missing external evidence as PENDING. | Real local read |
| scan / preflight | Real `npm pack --dry-run`, real `git remote get-url`, real SHA-256, fail-closed exclusion scan (13 blocker patterns), real tarball inspector. | Real local process |
| Auth inventory / challenge router | Static provider list; deterministic classifier; fail-closed for unknown; `realChallengeGate=PENDING` frozen. | Contract |
| KeePassXC | Injectable read-only adapter; argv/env allowlist; protected attribute read refused unless verified; secure prompt is a callback only. **No production caller, no real CLI invocation.** | Contract |
| WebAuthn | Pure validation of origin `https://www.npmjs.com`, RP ID `npmjs.com`, 10-min freshness, challenge replay set, credential/algorithm; any enablement attempt rejected. **No browser/signature code.** | Contract |
| npm exec | Versioned catalog v2, 24 shapes: 3 contract-supported (`--version`, `view <pkg> version`, `whoami`), 21 unsupported. Note: CLI command-registry `unsupported` shapes exit 4, while npm-exec catalog `unsupported` shapes are policy blocks (exit 3). `NpmProcessRunner` is injected; launcher is `pty-stub` (`verified:false`). CLI injects a recording runner. **No child process, no PTY/TTY.** | Contract + recording |
| Scheduler | 13-state machine, legal-transition guard, `node:sqlite` DatabaseSync with 6 tables, audit events, `UNKNOWN_OUTCOME` quarantine, ≥2s Trust spacing, cancellation. Public `batch run` writes only a `prepared` run record (`realExecution=PENDING`, `writes=0`). | Real state / contract execution |
| Publish / Stage | Pure workflows: candidate digest binding, first-Stage placeholder confirmation, 6-field approval summary, `UNKNOWN_OUTCOME` / `POSTCONDITION_MISMATCH`, no retry. CLI boundaries: recording read + trapping write. | Contract + trapping |
| Trust | Stage-only policy, conflict stop, revoke never mutates, deadline requires versioned official evidence. CLI read recording / write trapping. | Contract + trapping |
| OIDC | Generates YAML template string (reviewed SHA only from caller, `contents: read` + `id-token: write`, `npm publish --provenance`, no token), static fail-closed check. No file write, no GitHub call. | Contract |
| CI / distribution | No `.github/workflows`; `private:true`; no `bin`. | Not implemented |

## 4. Upstream facts that constrain implementation (verified 2026-11-29)

- **npm Stage exists** (`https://docs.npmjs.com/cli/v11/commands/npm-stage`, edited 2026-09-30). Real subcommands: `publish`, `list`, `view`, `approve`, `reject`, `download`. `stage publish` needs no 2FA (any token type); `stage approve`/`reject` require 2FA. Staging a new package creates a placeholder version sharing the semver index; tag is immutable.
- **npm Trust exists** (`https://docs.npmjs.com/cli/v11/commands/npm-trust`): requires npm ≥ 11.15.0, package must exist, 2FA enabled, GAT-with-bypass unsupported. Real forms: `npm trust github|gitlab|circleci [package] --file ... --repository ... --allow-stage-publish|--allow-publish`, `npm trust list [package]`, `npm trust revoke [package] --id <id>`. `--allow-publish` is opt-in and must be avoided by default. Trusted publishing (`https://docs.npmjs.com/trusted-publishers`) requires npm ≥ 11.5.1 / Node ≥ 22.14.0; per-package trust configuration limit is **up to 10** (the v11 command page's "one configuration" note is superseded by the trusted-publishers page — cite the trusted-publishers page for the limit and fail closed on any existing conflicting entry rather than assuming a count).
- **Stage-only OIDC closed loop** (`https://docs.npmjs.com/staged-publishing`, `https://docs.npmjs.com/trusted-publishers`): a GitHub-hosted runner with OIDC runs `npm stage publish` (no 2FA; "npm stage publish is always allowed" for a trust relationship). **`npm stage approve` always requires 2FA by a maintainer, via CLI or npmjs.com — it cannot be automated in unattended CI.** This is the intended human gate, not a defect. The CI workflow therefore publishes only to staging; approval is a separate manual step performed by the user with 2FA, followed by Registry read-back. Never claim automatic end-to-end Stage publish.
- **npm 2FA challenge handling** (source `npm/cli` `lib/utils/auth.js`, `otplease()`): on `EOTP` + `authUrl`/`doneUrl` it opens a browser via `webAuthOpener`, polls `doneUrl`, and uses the returned token as OTP; on plain `EOTP`/`E401 one-time pass` it prompts on TTY via `read.otp`. npm CLI does **not** perform WebAuthn signing itself; WebAuthn happens in the browser on npmjs.com.
- **KeePassXC Passkeys** (`https://keepassxc.org/docs/KeePassXC_UserGuide#_passkeys`): supported only through the Browser Integration service + KeePassXC Browser Extension with a connected database and "Enable Passkeys". `keepassxc-cli` is documented only as a general database tool; **no documented passkey signing command/API**. Protected attributes exposed by `show --show-protected` are internal fields, not a stable public signing API.
- **User decision 2026-11-29**: accept manual confirmation for the KeePassXC/Browser passkey path; keep the "no GUI by default" product goal for all non-Passkey flows. Automated headless Passkey remains Phase 2 BLOCKED, not claimed as production.

## 5. Catalog correction requirements (before any real npm adapter)

The current catalog contains shapes that do not match the real npm CLI. These are contract-only today and must be corrected against official source before being enabled:

| Catalog id | Current shape | Real npm shape | Required action |
|---|---|---|---|
| `npm-stage-inspect` | `stage inspect <stage-id>` | `stage view <stage-id>` | Rename shape and CLI edge; keep old alias unsupported. |
| `npm-trust-apply` | `trust apply <package> <repository> <workflow>` | `trust github [package] --file <f> --repository <r> --allow-stage-publish` | Rebuild shape; enforce `--allow-stage-publish` only; never generate `--allow-publish`. |
| `npm-trust-verify` | `trust verify <package>` | **No such subcommand** (real: github/gitlab/circleci/list/revoke) | Remove the fabricated shape from the catalog and replace the public `trust verify` command's execution route with `trust list [package]` (keep `trust verify` as a CLI-only alias that renders a real `trust list` read); never route to a fabricated npm shape. |
| `npm-trust-revoke` | `trust revoke <package>` | `trust revoke [package] --id <trust-id>` | Add required `--id`; keep destructive confirmation. |
| OIDC publish command | `npm publish --provenance` (direct) | `npm stage publish --provenance` (stage-only) | Change generator publish command to Stage publish; keep direct publish as a separate explicit opt-in; add unit/contract tests asserting no direct `npm publish` in the stage-only template. |

Every enabled shape needs: official source ref, exact argument validation, unit test, contract test, security test, and a real read test before any write test.

## 6. Target architecture and adapter contracts

Preserve the pure workflow modules. Replace only boundary implementations, one adapter at a time, each behind its own enablement gate. Do not flip a fake to a default implementation.

### 6.1 Environment probe adapter (Phase 1)
- Input: none. Bounded, offline by default. Optional Registry identity probe only when user selects it.
- Real checks required: node version+path, npm version+path, registry, `npm whoami`, KeePassXC CLI path+version, GUI process, KDBX path+lock state, named credential entry, passkey candidate metadata, browser runtime, git repo status.
- States: `READY`, `NEEDS_USER_ACTION`, `NOT_CONFIGURED`, `AUTH_EXPIRED`, `UNSUPPORTED`, `BLOCKED_BY_POLICY`. Each result carries evidence source + timestamp.
- Gate: OS integration test with timeouts; a passkey entry alone never yields READY for passkey.
- Reference environment: Windows 11 x64, Node 24.22.2, npm 11.19.1 (measured).

### 6.2 KeePassXC adapter (Phase 3, manual-confirm path)
- Real `keepassxc-cli` invocation with argv allowlist (`--version`, `show`, `-k`/`--key-file`, `--no-password`, `-a`/`--attributes`, `-q`/`--quiet`); approved logical field names (`UserName`/`URL`/`Notes`) are passed as `-a <name>` values, never as fabricated standalone flags such as `--notes`/`--username`/`--url` (verified against real `keepassxc-cli 2.8.0 --help`). The database master password is obtained only through a secure interactive TTY prompt callback and, if the CLI requires stdin, is written to a controlled pipe. It must never appear in argv, env, config, logs, manifests, state DB, or temp files, and must not be included in any returned result. JS strings are immutable, so "clear after use" is replaced by this verifiable invariant: no secret persistence and no secret in any observable output. Task 6 scope note: the keyfile-only read path is integration-tested with a real local CLI and isolated KDBX; for a keyfile-only database there is no stdin and no interactive prompt. This narrows the path exercised but does not weaken the no-secret-persistence and no-observable-secret invariants above for any password-bearing path.
- Approved field reads only. `KPEX_PASSKEY_PRIVATE_KEY_PEM` / `KPEX_PASSKEY_CREDENTIAL_ID` remain refused unless a separately authorized, documented experiment flag is set; never described as a stable signing API.
- Gate: isolated KDBX (created for this project at `D:/npm-passkey-test-resources/npm-passkey-test.kdbx`, keyfile `test-db.keyfile`) with real CLI unlock/read; negative tests for wrong password, missing entry, protected attribute.
- Passkey signing stays a manual browser-confirm flow per user decision.

### 6.3 npm process runner (Phase 3)
- Replace `pty-stub` with a real launcher: exact npm executable, `spawn`/`node-pty` with TTY semantics preserved on Windows (ConPTY) and POSIX PTY.
- Child env: existing `NPM_CHILD_ENV_ALLOWLIST` (15 names); strip `NPM_CONFIG_*` and all secret-pattern vars; never mutate global/user npm config.
- Handle `otplease` shapes: recognize `EOTP` + `authUrl`/`doneUrl` (route to browser/manual) and classic OTP prompt (TOTP only for explicitly configured entries); unknown challenges fail closed (exit 3/4), no provider fallback.
- Output: redact stdout/stderr via `redact()`; accurate exit code; timeout; cancellation; shell-injection-safe argv (no `shell:true`).
- Gate: representative real commands (`--version`, `view <pkg> version`) through the public CLI with TTY preserved; `whoami` with authorized test account.

### 6.4 Registry read adapter (Phase 4/5)
- Real read-only queries: package version, dist-tags, stage list/view, trust list, owner ls. Source + timestamp on every result.
- Postcondition read-back after each authorized write: version, dist-tag, tarball digest. Unavailable read-back → `UNKNOWN_OUTCOME`, never success.
- Two separate gates: (a) pre-write publish-path evidence (`evidence-gate.ts`, currently requires `registryReadBackProven` only for the direct path) and (b) post-write read-back verification. Stage writes must not skip (b) merely because (a) does not require it.
- Gate: disposable package; real read evidence recorded.

### 6.5 Batch executor (Phase 4)
- Connect `BatchScheduler.executeOne` to real runners; serialize writes; bounded read concurrency; obey ≥2s Trust spacing.
- Capability remains non-cryptographic binding (hash + operations + digest + expiry); document this explicitly — it is a coordination guard, not a signature.
- Resume/reconciliation: keep `UNKNOWN_OUTCOME` quarantine and `confirmResume`; never replay non-repeatable operations.
- Gate: disposable batch run with interruption, restart, reconcile (applied / not-applied / unavailable / digest-mismatch), and no duplicate successful write.

### 6.6 Stage-first publish adapter (Phase 5)
- Real `npm stage publish/list/view/approve/reject/download` through the verified npm process runner only.
- Prove first-Stage placeholder consequence and no-repack/byte-identity from official evidence for the measured npm version before any Stage write. Verify candidate digest against downloaded tarball.
- Stage-first is default; direct-first remains a separate opt-in with `directRisk` confirmation.
- The gate is a two-party loop: automated stage publish, then **manual 2FA approve by the maintainer** (CLI or npmjs.com). Approve must not be automated or simulated; record who approved, when, and the observed Registry result.
- Gate: disposable package completes preflight → stage publish → read-back → human approve → verify; every write has observed Registry postcondition.

### 6.7 Trust + OIDC adapter (Phase 6)
- Real `npm trust github --allow-stage-publish`; stop on existing/multiple/conflicting configs; never auto-revoke.
- OIDC generator must write the reviewed YAML to a user-selected path; validate the written file; require full reviewed Action SHAs supplied by caller (never invented/fetched); GitHub-hosted runner; least privilege.
- **The generated CI job must run `npm stage publish --provenance`, not `npm publish --provenance`.** Direct publish stays a separate explicit opt-in and must never appear in the stage-only template.
- Stage-only OIDC closed loop: CI stages the package via OIDC (no 2FA); a maintainer then approves with 2FA outside CI; Registry read-back verifies the release. This human gate is mandatory by npm design — never claim unattended end-to-end publish. No persistent write token.
- Gate: disposable package + repo (`Swcmb/npm-passkey-publisher-test`, private, created 2026-11-29) + workflow + explicit user authorization.

### 6.8 Distribution and CI (Phase 7)
- Add `.github/workflows/ci.yml`: lint, typecheck, 7 test suites, license, public-hygiene. Linux + macOS jobs before advertising cross-platform.
- Add `bin` entry, build output, package content allowlist, clean-environment install test. `private:true` stays until gates pass; publishing the tool itself requires separate explicit authorization.

## 7. Security invariants (must hold in every phase)

1. Never bypass npm 2FA; no long-lived bypass-2FA write token.
2. No impersonation of private Registry APIs.
3. No arbitrary WebAuthn origin/RP ID; keep frozen expected values.
4. No persistence of Passkey private key, OTP, assertion, cookie, or OIDC token.
5. No secrets in argv, env, logs, manifests, state DB, or temp files.
6. No blind retry of uncertain publish/approve/reject/revoke.
7. Never label mock/contract/recording as real-service evidence.
8. No destructive testing on production accounts/packages.
9. Do not weaken an existing gate to enable a live adapter.
10. Every real external write requires explicit authorization.
11. Enablement of each adapter is a separate reviewable change with security tests.
12. Preserve the T-2 side-effect counter guard in routing.

## 7.1 Real-gate contract (uniform)

Every §6 "Gate:" must be recorded as a machine-checkable evidence object, not prose:

| Field | Requirement |
|---|---|
| gateId | Stable identifier per adapter/phase (e.g. `P3-npm-runner-read`). |
| status | `PENDING`, `PASS`, or `BLOCKED`. Only `PASS` upgrades a label. |
| evidenceSource | Command output path or URL; for real service, the Registry/API URL plus version. |
| observedAt | ISO-8601 timestamp. |
| version | npm/node/KeePassXC version actually observed. |
| verificationCommand | Exact command that produced the evidence (re-runnable). |
| exitCodeMapping | Which exit code maps to PASS / FAIL / BLOCKED per §9. |
| blocks | Phases/capabilities blocked while status is not PASS. |

A gate with missing `evidenceSource` or `observedAt` is `PENDING`. On FAIL, the dependent capability stays disabled and exit code follows §9. This aligns with Prompt.md §17 phase gates.

## 8. Compatibility

Measured: Windows 11 x64, Node 24.22.2, npm 11.19.1, KeePassXC CLI 2.8.0. npm Trust/Stage need ≥ 11.15.0 and Node ≥ 22.14.0; trusted publishing needs npm ≥ 11.5.1 / Node ≥ 22.14.0. Playwright/headless Chromium not installed. Only claim OS/version combinations actually tested. `node:sqlite` requires Node 22+; package engines pin 24.22.2.

Preconditions to verify before relying on the TTY runner (Phase 3): `node-pty` native build succeeds on Windows + Node 24; ConPTY is available; if the native build fails, the runner degrades to `manual-only` and the TTY-preservation gate stays `BLOCKED` — it must not be silently claimed. Install Playwright/headless Chromium only after a real npm WebAuthn path is proven (Phase 2 remains BLOCKED).

## 9. Error handling and exit codes

`0` success, `1` operational failure, `2` usage error, `3` policy block, `4` user action required / PENDING / UNKNOWN_OUTCOME. Keep fail-closed mapping: secret or npm-exec-catalog policy block → 3; CLI command-registry `unsupported`/`planned`, missing confirmation, PENDING, or UNKNOWN_OUTCOME → 4; real boundary failure → 1. The two catalogs use different exit codes for "unsupported" — do not unify them.

## 10. Real integration test requirements

Four layers stay distinct: unit, contract, integration (real local process/KDBX/SQLite), real-service (authorized disposable npm account/package/repo). Real-service tests: default off, never in PR CI, isolated resources, explicit user authorization, positive + negative cases (wrong origin/RP, expired/replayed challenge, wrong credential, unlock failure, timeout, cancel, invalid registry response, unavailable read-back, digest mismatch, expired batch approval, duplicate op, repo/workflow mismatch, trust conflict).

## 11. Test resources (measured 2026-11-29)

- Node 24.22.2 / npm 11.19.1 installed at `D:/ProgramFiles/node24/node-v24.22.2-win-x64` (not on PATH; prepend per command).
- KDBX: `D:/npm-passkey-test-resources/npm-passkey-test.kdbx`, keyfile `test-db.keyfile`, entry `npm-test-placeholder`.
- GitHub: `Swcmb/npm-passkey-publisher-test` (private).
- npm test account/package: **BLOCKED — user must register/login personally** (email + human verification required). `npm whoami` currently E401. No real Registry write tests until provided.

## 12. Delivery rules

Small independently verifiable tasks; run the relevant test before each commit; Conventional Commits with `[AI]` marker; update `PLAN.md` after each commit with task/test/commit/push; push verified commits regularly; stop at a failed phase gate; continue only with independent work that cannot misrepresent or bypass a blocked capability. Completion requires Open Code Review per `rules/open-code-review.md` with verified coverage.
