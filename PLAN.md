# PLAN.md — Unified Integration Progress Ledger

> Current branch: `integration/unified` (from `ci-baseline` @ `83e5b0e`, merging `feat/production-integration` @ `4702890`)
> Integrated lines: stacked auth/WebAuthn/CI/Doctor line (#11→#18) + `feat/production-integration` line (#10)
> Specs: `project-context/specs/production-implementation-spec.md`, plus per-task specs linked below
> Last updated: 2026-11-30
>
> This ledger preserves the historical records of both development lines. PR #9 is the only merged PR;
> all other PR numbers below remain OPEN at the time of writing. Superseded duplicates are marked explicitly.

## Environment baseline (verified, real observations)
| Item | Value |
|---|---|
| Node | v24.22.2 at `D:/ProgramFiles/node24/node-v24.22.2-win-x64` (prepend to PATH) |
| npm | 11.19.1 |
| keepassxc-cli | 2.8.0 (real; `--version` observed) |
| Test KDBX | `D:/npm-passkey-test-resources/npm-passkey-test.kdbx` + `test-db.keyfile`, entry `npm-test-placeholder` (keyfile-only, no master password) |
| Real read (observed) | `show -k <keyfile> --no-password <db> <entry>` → summary; `-a Username -a URL` → `test-user` / `https://registry.npmjs.org` |
| Fabricated arg | `--no-interactive` is NOT accepted by real `show`; must be removed |
| Public CLI | no KeePassXC caller today; adapter used only in tests via injected strict fake (stdin forbidden) |

## Tasks (SDD)
### K1 — Correct argv shape + allowlist — DONE
- [x] Remove `--no-interactive`; add `-k/--key-file`, `--no-password`, `-a/--attributes`, `-q/--quiet`; route field reads through `-a <name>`.
- [x] Contract tests assert exact real shapes + reject fabricated token.
- Commit: `970f580` · Push: done · Review: Approved (0 Critical/0 High/0 Medium, controller diff review)
- Verified: contract 185/185, security 162/162, lint OK, typecheck OK.

### K2 — Real runner + enablement gate — DONE (review APPROVED)
- [x] Real `KeepassCliRunner`: `execFileSync`, timeout, `windowsHide`, no `shell:true`, redaction, `env:{}`.
- [x] Opt-in enablement switch; default stays contract/recording; no fake flipped to default; fail-closed.
- [x] Public CLI caller behind gate (`auth keepass-read`, registered `hidden: true` to satisfy docs-truth; 6 existing hidden precedents); security tests.
- Commit: `c517439` · Push: done (`970f580..c517439`) · Review: independent review APPROVED (0 Critical/High/Medium); OCR PASS (Non-DSH Delegation Mode)
- Verified: unit 348/348, security 169/169, contract 185/185, lint OK, typecheck OK.
- Deviations from brief (both approved by controller after verification): (1) `hidden: true` needed for docs-truth; (2) allowlist backfilled 4 baseline-tracked files (PLAN.md, SDD plan, 2 specs) that were missing since `970f580` — C-16 reproduced as failing on baseline HEAD; no content changes to those files.

### K3 — Integration + docs truth — DONE (review APPROVED)
- [x] Real keyfile-only reads against isolated KDBX (version, summary, attribute); negatives: missing entry, wrong keyfile, protected attribute disabled.
- [x] Evidence labels: real → `Integration-tested (real local CLI/KDBX)`; default → `Contract only`; Passkey/Registry/OIDC → `PENDING`.
- [x] Update feature-status.md, README, allowlist; spec §6.2 removed fabricated `--no-interactive`.
- Commit: `a33de10` · Push: done (`164e024..a33de10`) · Review: independent review APPROVED (0 blocking; 3 Low); OCR 0 reviewable (doc/test files excluded by defaults; host-agent + reviewer covered)
- Verified: full 11-gate green — lint/typecheck OK; unit 348, contract 185, integration 25 (6 real K3 cases executed, 0 skip), security 169, webauthn:contract 9, phase-gates 4, e2e 47; check:license + check:public-hygiene OK. Graceful-skip bidirectional check: missing resources → 6 skip / exit 0.
- K3 review Low findings: L1 fabricated `--notes`/`--username`/`--url` still in spec §6.2 → FIXED in `021146f`; L2 version hardcoded `2.8.0` (known, non-blocking); L3 adapter note understates real read (known, non-blocking, source file out of K3 scope).
- Controller verified: docs-truth locked zones (README CLI commands + npm catalog tables) byte-identical to parent; allowlist missing=0/stale=0; 6 integration cases real CLI stderr observed.

### Final fix — spec §6.2 remaining fabricated tokens — DONE
- Commit: `021146f` · Push: done (`a33de10..021146f`) · contract re-verified 185/185 green.
- Removed `--notes`/`--username`/`--url`; allowlist now real shapes `-k/--key-file`, `--no-password`, `-a/--attributes`, `-q/--quiet`; logical field names via `-a <name>`.

## Deferred / blocked
- stdin password path for password-bearing DB — out of scope (strict fake forbids stdin; no such DB in scope).
- Passkey signing / browser integration — BLOCKED by user decision (manual confirm accepted).
- npm PTY runner (Task 5), batch executor (7), Stage (8), Trust/OIDC (9), distribution (10) — separate branches/resources.

## Verification log
- 2026-11-29 · K1 · contract 185/185, security 162/162, lint OK, typecheck OK · commit `970f580` · review Approved
- 2026-11-29 · K2 · unit 348/348, security 169/169, contract 185/185, lint OK, typecheck OK · commit `c517439` · Node v24.22.2 / npm 11.19.1 · independent review APPROVED (0 Critical/High/Medium) · OCR PASS (Non-DSH Delegation Mode)
- 2026-11-29 · K3 · full 11-gate green (unit 348, contract 185, integration 25, security 169, webauthn 9, phase-gates 4, e2e 47, lint/typecheck/license/public-hygiene OK) · commit `a33de10` · independent review APPROVED · OCR 0 reviewable (all doc/test files, excluded by defaults; host-agent + reviewer covered)
- 2026-11-29 · Final spec fix · contract 185/185 · commit `021146f` (removed remaining fabricated keepassxc-cli argv tokens)
- 2026-11-29 · C-16 baseline check · `git ls-tree HEAD` vs baseline allowlist → 4 tracked files missing (PLAN.md, SDD plan, 2 specs); reproduced failure at `970f580`; fixed in K2 allowlist backfill.
- 2026-11-29 · Task 6b TOTP Broker · spec round 1 FAIL → round 2 PASS; RED 3 files fail → GREEN 15/15 → full 11-gate chain exit 0 (unit 358, contract 193, integration 25+1 skip, security 179, webauthn 9, phase-gates 4, e2e 47, lint/typecheck/license/hygiene OK); OCR PASS · commit `091d65b` (local, not pushed).
- 2026-11-29 · Whole-branch final review · READY TO MERGE (final-auditor, 0 Critical/High; 11-gate all green re-run). One Medium doc-consistency finding (phase-gates.md:17/:101 stale "KeePassXC unverified") → fixed in the follow-up commit below.
- 2026-11-29 · Docs consistency fix · docs/phase-gates.md:17/:101 aligned to "keyfile-only local read integration-tested; password-bearing + real-service PENDING"; PLAN.md review statuses unified to APPROVED.
- 2026-11-29 · Task 7a OTP injection · spec round 1 FAIL → round 2 PASS; RED 3 files fail → GREEN 19/19 → full 11-gate chain exit 0 (unit 364, contract 196, integration 25+1 skip, security 189, webauthn 9, phase-gates 4, e2e 47, lint/typecheck/license/hygiene OK); OCR PASS (Non-DSH Delegation Mode; 2 genuine reviewables, 2 self-review fixes applied then gate re-run; 0 Critical/High/Medium/Low) · evidence `.superpowers/sdd/cce/review-task7a-otp-injection.txt`.

- 2026-11-30 · Unified integration hosted CI · run `46288869713` completed/**success** — `gates (ubuntu-latest)` +
  `gates (windows-latest)` both success, 15/15 steps each, headSha `1c172db`; PR #19 OPEN. Static-gate evidence
  only; no real-service claim.

## Task 5 — npm PTY runner (separate branch, merged into Broker line)
- Branch: `agent/task-5-npm-pty-runner` (from `origin/main` @ `a841b70`); cherry-picked into `agent/task-6-auth-broker-totp` as `3966be7`.
- Spec: `project-context/specs/npm-pty-runner-spec.md`; plan: `docs/superpowers/plans/2026-11-29-npm-pty-runner.md`.
- Deliverable: opt-in `createRealNpmPtyRunner` (node-pty, Worker + Atomics, argv-array/no-shell, env allowlist, timeout/kill, ANSI strip, redaction). Public CLI default remains the recording edge.
- Verified: full 11-gate green; opt-in real local `npm --version` PTY test passes under `NPM_PASSKEY_REAL_PTY_INTEGRATION=1`.
- Review: OCR PASS (Non-DSH Delegation Mode; MEDIUM timeout/orphan + LOW unused parentPort found and fixed).
- Commit: `9e65158` · Push: done (`agent/task-5-npm-pty-runner` remote verified) · PR: #12 OPEN (base `main`, not merged).

## Task 6b — Authentication Broker: KeePassXC TOTP Provider (completed)
- Branch: `agent/task-6-auth-broker-totp` (from `feat/keepass-real-adapter` @ `8083e4a` + cherry-picked Task 5 @ `3966be7`); base gate verified green.
- Spec: `project-context/specs/auth-broker-totp-spec.md` — independent review round 1 FAIL (2 Critical + 5 High) → all resolved → round 2 VERDICT PASS; 2 non-blocking Low also fixed.
- Plan: `docs/superpowers/plans/2026-11-29-auth-broker-totp.md`.
- Deliverable: `src/auth-broker.ts` — real RFC 6238 (HMAC-SHA1/256/512 via node:crypto, strict base32 decode, RFC 4226 dynamic truncation), KeePassXC→TOTP code provider with dual fail-closed gates (`verifiedTotp` + adapter's own `verifiedOperations.totp`), `asRouteDependency()` plugs into `challenge-router` without changing it, `safeReason()` secret hygiene.
- RED: 3 new test files failed with ERR_MODULE_NOT_FOUND (module missing). GREEN: 15/15 targeted tests pass (6 RFC 6238 Appendix B vectors, dual gates, secret sentinels).
- Full 11-gate: chain exit 0 — lint/typecheck OK; unit 358/358; contract 193/193; integration 25 pass + 1 opt-in skip; security 179/179; webauthn:contract 9/9; phase-gates 4/4; e2e 47/47; check:license + check:public-hygiene OK (6 new files staged; allowlist missing=0/stale=0).
- OCR: PASS (Non-DSH Delegation Mode; 1 genuine reviewable `src/auth-broker.ts`; 0 Critical/High/Medium/Low). Evidence: `.superpowers/sdd/cce/review-task6b-auth-broker.txt`.
- Truth labels: this boundary = `Real TOTP credential-to-code computation boundary (contract/unit/security tested; real-cli TOTP read PENDING)`; live npm 2FA challenge / PTY stdin injection / WebAuthn / Registry writes = `PENDING`.
- Commit: `091d65b` (local, not pushed) · Push: PENDING · PR: none (external writes require explicit authorization).
- Next deferred task: PTY stdin writer + npm-output OTP challenge detector (live npm 2FA ceremony), then Passkey/WebAuthn bridge.

## Task 7a — npm OTP injection bridge (current)
- Branch: `agent/task-7-npm-otp-injection` (from `agent/task-6-auth-broker-totp` @ `d517b4a`); base gate verified green (lint/typecheck).
- Spec: `project-context/specs/npm-otp-injection-spec.md` — independent review round 1 FAIL (2 Critical: worker did not publish output before META_OTP_SEEN, echoed code into stdout; 4 High) → all resolved → round 2 PASS; round-2 Medium/Low (bare-otp detector contradiction, exported layout, CODE_LEN/READY store order, onExit final publish, terminate-once) resolved.
- Plan: `docs/superpowers/plans/2026-11-29-npm-otp-injection.md`.
- Deliverable: `src/npm-otp-injection.ts` — exported `OTP_SAB_LAYOUT` (8-Int32 header + 1 MiB output + 64 B code area), `defaultOtpPromptDetector`, `scrubCode`, `createNpmOtpInjectionRunner`. Eval'd worker publishes raw output + META_LEN on every chunk, built-in regex sets META_OTP_SEEN, setInterval polls CODE_READY and writes one code to PTY stdin; main thread uses short-slice `Atomics.wait`, requires TWO independent gates, reads the broker source once on the main thread, stores CODE_LEN before CODE_READY, fails closed on absent opt-in/unsafe options/source failure, scrubs the exact code and zeroes the code area on DONE/ERROR/timeout.
- RED: 3 new test files (unit/contract/security) failed with ERR_MODULE_NOT_FOUND. GREEN: 19/19 targeted tests pass via a real-thread scripted fake worker (`test/fakes/strict-otp-worker.ts`) that captures `term.write()` and drives the SAB protocol.
- Full 11-gate: chain exit 0 — lint/typecheck OK; unit 364/364; contract 196/196; integration 25 pass + 1 opt-in skip; security 189/189; webauthn:contract 9/9; phase-gates 4/4; e2e 47/47; check:license + check:public-hygiene OK (7 new files staged; allowlist missing=0/stale=0).
- Truth labels: this boundary = `Real npm PTY OTP-injection integration boundary (contract/unit/security tested; live npm 2FA ceremony PENDING; npm prompt text and term.write contract-only assumptions)`; live npm prompt observation / 2FA ceremony / WebAuthn / Registry writes = `PENDING`.
- Commit: `7b5d3f4` + `f9d17d6`. Push: done (remote HEAD `f9d17d6bdcf89361e73ed8de4e049dbb2c976173`). PR: #14 OPEN (base `agent/task-6-auth-broker-totp`, https://github.com/Swcmb/npm-passkey-publisher/pull/14, not merged).
- Next deferred: live npm 2FA ceremony with a real account/prompt and explicit authorization; public CLI/production wiring of the broker automation flags; Passkey/WebAuthn bridge.

## Direction correction — passkey-only npm accounts (2026-11-29)
- Verified from npm/cli `lib/utils/auth.js` and npm/npm-profile `lib/index.js`: an npm account that has registered a passkey/security key gets a Web OTP challenge — `err.code === 'EOTP'` with `authUrl` + `doneUrl`; `webAuthOpener` opens `authUrl` and polls `doneUrl` for a `token`, which npm retries as `otp`. It is NOT a six-digit TOTP.
- Consequence: Task 6b TOTP provider and Task 7a OTP-injection bridge remain valid code boundaries but do NOT satisfy a passkey-only account's live publish 2FA. Do not wire them into that path. This correction was triggered by the user statement "npm只支持通行密钥" and supersedes the earlier plan to write a `Totp` KeePassXC attribute.
- User decisions: proceed with a WebAuthn headless PoC; accept manual confirmation for KeePassXC passkey (no silent GUI automation); never present contract/fake results as real WebAuthn/npm acceptance.

## Task 8 — WebAuthn headless PoC (current)
- Branch: `agent/task-8-webauthn-headless-poc` (from `agent/task-7-npm-otp-injection` @ `3afa434`); base 11-gate verified green.
- Spec: `project-context/specs/webauthn-headless-poc-spec.md` — independent review round 1 **不通过** (4 High: redact() cannot mask URL/PEM, unverified KeePassXC PEM format hardened as a rule, replay TOCTOU + optional seenChallenges fail-open, feature gate "byte-equal" on object + omission fail-open) → all resolved → round 2 **条件通过** (2 Medium + 2 Low) → all resolved → round 3 **VERDICT: PASS**.
- Plan: `docs/superpowers/plans/2026-11-29-webauthn-headless-poc.md`.
- Deliverable: `src/webauthn-headless-poc.ts` — injectable boundary: `parseLauncherInvocation` (shell-appended URL, npm-origin allowlist, https-only, userinfo rejection, fixed-enum reasons), `observeWebOtpChallenge` (EOTP `authUrl`/`doneUrl` pair validation, normalized distinctness, no polling reimplementation), `adaptPasskeyCredential` (PEM→base64url in-memory, PKCS#8 + SEC1→PKCS#8, SPKI derivation, fixed-enum reasons, rpId gate), and `runHeadlessCeremony` (async, immutable feature gate default-safe, atomic replay add before first await, async timeout-bounded manual gate, injected headless browser, cleanup-error override, decision→exitCode map). No Playwright dependency; no public CLI/help/catalog change; `runNpmExec` flags unchanged.
- Verified upstream facts from official source: `otplease` TTY requirement + EOTP `authUrl`/`doneUrl`; `webAuthOpener` parallel open + doneUrl polling (200→token, 202→retry-after); `npm_config_browser` via `@npmcli/promise-spawn` `open()` shell-appends URL (not `%s`); Playwright Credentials `create()`/`install()` field shapes.
- RED: 3 new test files (unit/contract/security) failed with ERR_MODULE_NOT_FOUND. GREEN: 40/40 targeted tests pass (unit 17, contract 13, security 10) with injected fake browser/gate/seen-set.
- Full 11-gate: chain exit 0 — lint/typecheck OK; unit/contract/integration/security/webauthn:contract/phase-gates/e2e all exit 0; check:license + check:public-hygiene OK (6 new files + allowlist updated). Re-run after OCR fixes: 11 pass / 0 fail.
- OCR gate: PASS — Non-DSH local `ocr` v1.14.4 Delegation Mode; `delegate preview` + `delegate rule` + host review of all 2 reviewable files (source reviewed twice, pre- and post-fix); evidence `.superpowers/sdd/cce/review-task8-webauthn-headless-poc.txt` (local-only, gitignored). Pass 1 found 1 High (raw exception text echoed credentialId/key/URL/token into `result.error`) + 3 Medium (supplied PEM keys decoded but not crypto-validated; unguarded `JSON.stringify(featureState)` could throw instead of failing closed; `gateEvaluated=false` reported after the gate ran). All four fixed with regression tests; pass 2 on final state: 0 Critical / 0 High / 0 Medium / 0 Low; all five probes fail closed.
- Truth labels: launcher parsing / challenge observation / credential adaptation / ceremony orchestration = `Contract/unit/security tested with injected fakes`; real Playwright/Chromium + real npm WebAuthn challenge = `PENDING`; real KeePassXC passkey read = `BLOCKED (no passkey entry in test KDBX; user accepts manual confirmation)`; public CLI/production wiring = `PENDING`.
- Commit: `38b37bf` (implementation) + `6fceef5` (PLAN hash record). Push: done — `origin/agent/task-8-webauthn-headless-poc` @ `6fceef51bbb4a27a4d1cc4fdce7ce2c8a6afcfc2` (SSH fallback after HTTPS connection reset). PR: #15 OPEN, base `agent/task-7-npm-otp-injection` (stacked), https://github.com/Swcmb/npm-passkey-publisher/pull/15 — created with explicit user authorization. Verified after commit: full 11-gate re-run 11 pass / 0 fail. PR #13 and #14 each received an explicit evidence-boundary comment: TOTP provider / stdin OTP injection are contract-only and NOT live 2FA for passkey-only npm accounts (Web OTP `authUrl`/`doneUrl` path). PRs #10-#15 all remain OPEN, none merged.
- Next deferred: install Playwright with explicit authorization; observe a real npm `authUrl`/`doneUrl`; verify real KeePassXC passkey format; wire a public opt-in after the real gate; Registry writes / Stage / Trust / OIDC remain downstream.

## Task 9 — Real headless WebAuthn factory (current)
- 分支: `agent/task-9-playwright-real-webauthn`（基于 `agent/task-8-webauthn-headless-poc` @ `317d310`）；基线门禁已验证通过。
- 用户明确约束: Playwright 内置到项目（或代为安装）；默认浏览器选 Edge；**不使用 Playwright bundled Chromium**，只用系统已安装的 Chrome 或 Edge。
- 依赖: `playwright@^1.65.1` 写入 `dependencies`（动态导入、opt-in，公共 CLI 启动不加载），`package-lock.json` 同步更新。已停止 bundled Chromium 下载任务，确认 `chromium-1255` 未下载。
- 交付物: `src/webauthn-playwright-real.ts` —— 实现 Task 8 的 `HeadlessBrowserFactory` 真实版本：`channel: 'chrome' | 'msedge'`（默认 `msedge`）、可选 `executablePath`、显式 `headless` + 隔离 profile、`credentials.create()/install()` + seed/install/navigate/close、`afterNavigate` hook（解决 WebAuthn 异步断言与 session 关闭竞态）；fail-closed，无公共 CLI 接线。
- 真实浏览器集成测试: `test/integration/webauthn-playwright-real.integration.test.ts` —— 真实 Microsoft Edge 158 + Playwright Credentials 虚拟认证器产生真实 `navigator.credentials.get()` ECDSA P-256 断言，用 `node:crypto.verify('sha256', signedData, spkiKey, signature)` 验签通过，`runHeadlessCeremony` 在真实浏览器下达到 `contract-passed`。RP 页面通过 `page.route()` 离线伪造 —— 不是真实 npm challenge。
- 修复记录: 签名字段应为 `assertion.response.signature`（非 `assertion.signature`）；`KeyObject` 无 `verify` 方法，改用 `node:crypto.verify`；ceremony 过早 close 页面导致断言读不到，新增 `afterNavigate` hook。
- 验证: 全量 11-gate 两次运行均 11 pass / 0 fail（OCR 修复前后各一次）；test:integration 28 tests / 27 pass / 0 fail / 1 skip，两个真实 Edge 用例通过。
- OCR: PASS — Non-DSH local `ocr` v1.14.4 Delegation Mode；pass 1 发现 1 Medium（`close()` 无 try/finally，context.close() 失败会跳过 browser.close() 导致浏览器进程泄漏）+ 1 Low（测试头注释误称 "REAL Chromium"，实际为系统 Edge 且用户明令禁止 Chromium），均修复；pass 2 最终状态 0 Critical / 0 High / 0 Medium / 0 Low。证据 `.superpowers/sdd/cce/review-task9-playwright-real.txt`（本地 gitignored）。
- 证据边界: 真实 Edge WebAuthn 断言 = `Integration-tested`；真实 npm `authUrl`/`doneUrl`、真实 KeePassXC passkey read、公共 CLI opt-in wiring = `PENDING/BLOCKED`。不得把离线 RP 页面误称为真实 npm challenge。
- Commit: `25faa1d`（实现：8 files，435 insertions / 10 deletions）+ `44fa536`（PLAN/OCR 回填）。Push: done — `origin/agent/task-9-playwright-real-webauthn` @ `44fa53655474bae1e1df352a85380fc90dd26075`（HTTPS 推送成功）。PR: #16 OPEN，base `agent/task-8-webauthn-headless-poc`（stacked），https://github.com/Swcmb/npm-passkey-publisher/pull/16。PRs #10–#16 均 OPEN，未合并。
- Next deferred: 观察真实 npm `authUrl`/`doneUrl`、真实 KeePassXC passkey read、公共 opt-in 接线。

## Task 10 — P0 CI baseline (current)
- 分支: `ci-baseline`（基于 `origin/agent/task-9-playwright-real-webauthn` @ `9b2111a`，stacked；**非** PR #16 的 head 分支）。注意 `origin/main` @ a841b70 不含 Task 1–9 代码，故不能从 main 切分支。
- 规格: `project-context/specs/ci-baseline-spec.md` — 独立审查 round 1 FAIL（6 High）→ round 2 FAIL（2 High: CI runner 预装浏览器前提 / 分支保护冲突）→ round 3 **VERDICT: PASS (implementation-ready)**。
- 计划: `docs/superpowers/plans/2026-11-29-ci-baseline.md`。
- 交付物: `.github/workflows/ci.yml`（11-gate on push:main + PR，least-privilege `contents: read`，pinned actions，无 secrets，无 registry 写）；`test/integration/system-browser.ts`（存在性检测，永不启动浏览器/下载/返回 bundled Chromium，固定优先级 EXPLICIT_SKIP > INVALID_CHANNEL_OVERRIDE > valid override(仍验证存在) > auto-detect(msedge 优先)）；`test/unit/system-browser.test.ts`（11 用例：10 个检测 + 1 个 CI gate 子进程断言，host-independent）。
- 集成测试门控: `webauthn-playwright-real.integration.test.ts` 用检测结果决定 channel 与 skip reason，标题动态生成；CI 设 `NPM_PASSKEY_SKIP_REAL_BROWSER=1` → `EXPLICIT_SKIP`（hosted runner **配置为**不跑真实浏览器仪式，hosted 实际行为待绿跑确认），本机有 Edge 时两个真实用例仍执行。
- TDD: RED（模块缺失 ERR_MODULE_NOT_FOUND，fail 1）→ GREEN（unit 11/11，integration 27 pass / 1 skip，两个真实 Edge 用例通过）。
- 证据边界: CI 绿标 = Contract-only static gate，不是 real-service evidence；CI **配置为**让真实浏览器测试 `EXPLICIT_SKIP`（hosted 观测待确认），真实 npm challenge / KeePassXC passkey / Registry 写仍 PENDING/BLOCKED。
- 全量 11-gate（Node 24.22.2 / npm 11.19.1，本机有 Edge）: 11 pass / 0 fail — lint/typecheck OK；unit 392、contract 209、integration 27 pass + 1 skip（两个真实 Edge 用例执行）、security 199、webauthn:contract 9、phase-gates 4、e2e 47；check:license + check:public-hygiene OK。
- OCR: Non-DSH local `ocr` v1.14.4 Delegation Mode；pass 1 FAIL（H1/M1/M2/L1/L2/L3）→ 修复 → pass 2 PASS（2 Low）→ 再修复（PLAN 计数、DEVNOTES 变量表、pathDirectories 宿主分隔符）→ pass 3 **PASS，0 findings**；evidence `.superpowers/sdd/cce/review-task10-ci-baseline.txt`（gitignored）。
- Commit: `dce40ce` · Push: done（`ci-baseline` remote verified `dce40ce2c3b53355630099b4f03fdaf4211d7f79`）· PR: **#17 OPEN**（stacked，base `agent/task-9-playwright-real-webauthn`）。

## Phase 1 — Doctor real environment probes (in progress)
- 分支: `phase1-doctor-probes`（基于 `ci-baseline` @ `faffa59`，stacked；**非** `main`，**非** PR #17 head）。
- 规格: `project-context/specs/phase1-doctor-probes-spec.md` — 独立审查 round 1 FAIL（5H/4M/3L）→ round 2 FAIL（2H: networkPolicy 输入通道 / comspec 冒充 npm path）→ round 3 **VERDICT: PASS (implementation-ready)**，仅 2 个非阻塞 Low。
- 计划: `docs/superpowers/plans/2026-11-29-phase1-doctor-probes.md`。
- 交付物: `src/doctor-probes.ts`（唯一允许运行有界本地版本命令的生产模块；可注入 exec/exists/env/now/platform/nodePath/npmPath；5s 超时、allowlist 子进程环境、redaction、固定枚举原因、平台感知浏览器存在性检测、绝不返回 bundled Chromium、零网络）；`src/doctor.ts` 扩展 `DoctorEvidence`/`ProbeEvidenceStatus`/`evidenceDetail`/`probeMode`/`networkProbe`，四档 `networkPolicy`、evidence 清洗与 `probes:` 渲染（离线输出逐字节不变）；`src/doctor-edge.ts` 新增 `createDoctorInputs()`；`src/cli.ts:119,166` 改用它；三份 RED 测试（unit/contract/security）+ opt-in integration 测试 + allowlist/docs truth 更新。
- TDD: RED 已确认（unit/security `ERR_MODULE_NOT_FOUND: src/doctor-probes.js`，contract `createDoctorInputs` 导出缺失）→ GREEN：unit 19/19、contract 2/2、security 3/3 新用例通过。测试中发现一处与规格冲突的断言（npm 未解析路径应标 `candidate` 而非 `observed`）已按规格修正；一处 security 用例意外调用真实 exec 已改为注入 fake。
- opt-in 真实本地门禁证据（`NPM_PASSKEY_REAL_DOCTOR_PROBES=1`，符合 `production-implementation-spec.md` §7.1 全部 8 字段）：`P1_DOCTOR_PROBE_LOCAL_EVIDENCE={"gateId":"P1-doctor-probe-local","status":"PASS","evidenceSource":"integration-tested-real-local-host","evidenceLabel":"Integration-tested (real local host); NOT Real-service verified","observedAt":"2026-11-29T16:33:16.750Z","version":"node=v24.22.2; npm=11.19.1","verificationCommand":"NPM_PASSKEY_REAL_DOCTOR_PROBES=1 npm run test:integration -- test/integration/doctor-probes.integration.test.ts","exitCodeMapping":"0=PASS (bounded version probes completed); 1=FAIL (probe failed or timed out); 3=BLOCKED_BY_POLICY (policy switch, zero probes)","blocks":"Real npm challenge / KeePassXC passkey read / Registry writes stay PENDING until their own authorized gates pass","timeoutMs":5000,"measured":{"node":"v24.22.2","npm":"11.19.1","git":"git version 2.55.0.windows.3","browser":"Google Chrome 158.0.8127.38"}}`。默认 skip 输出 `# NPM_PASSKEY_REAL_DOCTOR_PROBES ...`，CI 确定性不受影响。
- 证据边界: 本地版本探针 = `Integration-tested (real local host)`；注入式 unit/contract = `Contract-tested`；Registry identity = `BLOCKED_BY_POLICY`（零网络调用）；真实 npm challenge / KeePassXC passkey read / Registry 写仍 PENDING/BLOCKED。不得把本地版本证据升级为 real-service 或 supported-version 声明。
- 全量 11-gate（Node 24.22.2 / npm 11.19.1，`NODE_NO_WARNINGS=1`）: 11 pass / 0 fail — lint/typecheck OK；unit 412、contract 211、integration 29 tests / 27 pass + 2 skip（opt-in 本地探针门 + hermetic 浏览器门）、security 202、webauthn:contract 9、phase-gates 4、e2e 47；check:license + check:public-hygiene OK（allowlist missing=0 / stale=0）。
- OCR: Non-DSH local `ocr` v1.14.4 Delegation Mode；pass 1 FAIL（4 Medium：证据对象缺 §7.1 四字段 / 空跑断言 / 自比较恒等式 / 非字符串 source 崩溃；2 Low：退出码优先级未明 / status 测试名不实）→ 全部修复 → pass 2 **PASS，0 findings**；独立审查者逐项复核并用基线源码实测 golden 一致性。证据 `.superpowers/sdd/cce/review-phase1-doctor-probes.txt`（gitignored）。
- Commit: `3fc8d85` · Push: done（`phase1-doctor-probes` remote verified `3fc8d852ff836eeaa9f0b8a79ab2fb839879bab0`）· PR: **#18 OPEN**（stacked，base `ci-baseline`，https://github.com/Swcmb/npm-passkey-publisher/pull/18）。
- Backfill commit: `5ea80d7`（docs: [AI] Phase 1 - backfill commit and PR status）· Push: done · SDD progress ledger updated.

## feat/production-integration line — integrated (PR #10)

> Source: `git show 4702890:PLAN.md`. This line was developed in parallel from `origin/main` @ `a841b70`
> and overlapped 11 files with the stacked line. Its unique catalog/trust/OIDC corrections are kept;
> its duplicate doctor/CI implementations are superseded by Task 10 and Phase 1 above.

### Environment baseline (production line, verified)
| Item | Value |
|---|---|
| Node | v24.22.2 at `D:/ProgramFiles/node24/node-v24.22.2-win-x64` (prepend to PATH) |
| npm | 11.19.1 (satisfies Stage/Trust ≥ 11.15.0) |
| Real npm read | `npm view isexe version` → 4.0.0; `npm whoami` → E401 at the time (later resolved by user `npm login`, account `ianwusb`) |
| KDBX | `D:/npm-passkey-test-resources/npm-passkey-test.kdbx` + `test-db.keyfile`, entry `npm-test-placeholder` |
| GitHub test repo | `Swcmb/npm-passkey-publisher-test` (private) |

### Task P1 — Correct npm catalog shapes — DONE
- [x] stage view / trust apply github stage-only / remove trust-verify / trust revoke --id.
- Commit: `1b73e67` · Push: done · Unresolved: none.

### Task P2 — OIDC stage publish — DONE
- [x] `npm stage publish --provenance`, never direct publish.
- Commit: `4c12ac0` · Push: done · Unresolved: none.

### Task P3 — Doctor real bounded probes — SUPERSEDED
- This line's `e9d4e7d` + `cf319bf` (Windows npm probe fix) are superseded by the Phase 1 Doctor line above
  (`3fc8d85`), which adds evidence chains, four `networkPolicy` states, no-COMSPEC-as-npm-path honesty,
  and an opt-in real-local-host integration gate. Do not merge the older implementation.

### Task P4 — GitHub Actions CI — PARTIALLY SUPERSEDED
- This line's `c5f4d60` (Linux+Windows matrix) and `e460f98` (cross-platform quoting test) are kept in
  spirit but reimplemented: Task 10 (`dce40ce`) supplied the hermetic 11-gate job, and the 2026-11-30
  platform-seam fix below replaced the brittle quoting assertion. The unified workflow uses the Windows
  matrix with the hermetic skip at job level.
- CI runs observed on this line: `46237881571`, `46239100718`, `46239886081` — success on both OSes.

### Git checkpoint log (production line)
| Date | Commit | Description |
|---|---|---|
| 2026-11-29 | `1b73e67` | Task P1 catalog shapes |
| 2026-11-29 | `4c12ac0` | Task P2 OIDC stage publish |
| 2026-11-29 | `e9d4e7d` / `cf319bf` | Task P3 doctor bounded probes (superseded) |
| 2026-11-29 | `c5f4d60` / `e460f98` | Task P4 CI matrix + quoting test (superseded by Task 10 + platform seam) |
| 2026-11-29 | `e22b3ae` / `1e09699` / `4702890` | final accuracy, least-privilege and public-doc truth fixes |

### Final verification (production line at `4702890`)
- Full local gate: 11 commands pass, 782 tests / 0 fail (unit 349, contract 187, integration 22, security 164,
  webauthn 9, phase-gates 4, e2e 47); check:license + check:public-hygiene OK.
- Review: round 1 doc-truth drift fixed by `1e09699`; round 2 six Medium stale statements fixed by `4702890`;
  independent re-review `Ready to merge`; no Critical/High/Medium and no real-integration overclaiming.
- Catalog口径 self-consistent: 23 entries / 24 shapes / 3 supported / 20 unsupported.

## PR #11 / #12 — superseded duplicates (do not merge separately)
- #11 `feat/keepass-real-adapter` is an ancestor of #13's head — already absorbed.
- #12 `agent/task-5-npm-pty-runner` is NOT an ancestor of #13, but its functionality was re-implemented in
  #13 via commit `3966be7` (`feat(exec): [AI] add opt-in real npm PTY runner boundary`). Treat as superseded.

## P0 CI platform fix (2026-11-30) — DONE, hosted green
- Symptom: hosted run `46285614450` failed Unit Tests 411/412 in `test/unit/preflight-edge.test.ts`:
  `expected quoted artifactDir in ["pack","--pack-destination","C:\\tmp out dir","--json"]`.
  Root cause: `src/preflight-edge.ts` only quotes on `process.platform === 'win32'`, while the test
  hard-coded Windows quoting and therefore failed on Ubuntu.
- Fix (not a skip): added injectable `platform?: NodeJS.Platform` to `NativePackExecutorOptions`; computed
  `usesShell` once from `options.platform ?? process.platform` and passed it to both `prepareArgs` and
  `defaultNpmSpawn`, so quoting and the `shell:` decision cannot diverge. Rewrote the test into two
  host-independent cases: win32 quotes, POSIX keeps raw argv.
- TDD: RED confirmed (POSIX case failed with quoted arg) → GREEN 5/5; typecheck/lint OK.
- OCR: Non-DSH local `ocr` v1.14.4 Delegation Mode; self-audit found and fixed one latent seam divergence
  before final verdict; final **PASS, 0 findings**; evidence `.superpowers/sdd/cce/review-ci-linux-platform-seam.txt`.
- Commits: `62f4464` (`phase1-doctor-probes`), `83e5b0e` (cherry-pick on `ci-baseline`). Push: done —
  HTTPS reset fell back to SSH on both pushes, same as earlier phases.
- Hosted evidence: run `46286732474` (#18) **success**; run `46286784595` (#17) **success** — both
  `gates: success` with the fix. Full local 11-gate: 11 pass / 0 fail, unit now 413 tests.

## Unified integration (2026-11-30)
- Branch: `integration/unified` from `ci-baseline` @ `83e5b0e`; merged `feat/production-integration` @ `4702890`.
- Conflicts resolved (7):
  - `src/config.ts`: kept BOTH optional fields — `keepassRealAdapter` (security tests) and `probeMode` (doctor).
  - `.github/workflows/ci.yml`: union — Windows/Linux matrix from #10 + hermetic `NPM_PASSKEY_SKIP_REAL_BROWSER=1`
    at job level, `concurrency`, SPDX header and 20-minute timeout from Task 10.
  - `project-context/specs/production-implementation-spec.md` §6.2: kept the CORRECTED real `keepassxc-cli`
    argv (`-a <name>`); #10's side still contained the fabricated `--notes`/`--username`/`--url` flags that
    were explicitly removed by `021146f`.
  - `docs/feature-status.md`, `devnotes/DEVNOTES.md`, `docs/public-file-allowlist.txt`: kept the more accurate
    stacked-line text, then updated with observed hosted CI runs, the Windows matrix and catalog count 20.
  - `PLAN.md`: merged both ledgers into this unified document (most complete base from `phase1-doctor-probes`).
- Remaining real-service gaps (unchanged, must not be overclaimed): real npm `authUrl`/`doneUrl`, real
  KeePassXC passkey read/signing, public CLI production wiring, Batch executor, Stage publish, Trust/OIDC,
  distribution. These require real accounts/resources and their own authorized gates.
- Commits: `4d2439d` (merge production-integration line) · `d7378ab` (merge Phase 1 line) · Push: done
  (`integration/unified` remote verified; HTTPS reset fell back to SSH).
- PR: **#19 OPEN** — `integration/unified` → `main`, https://github.com/Swcmb/npm-passkey-publisher/pull/19.
- Hosted CI: run `46288869713` **success** — both `gates (ubuntu-latest)` and `gates (windows-latest)` completed
  with `conclusion: success`; all 15 steps green on each OS (headSha `1c172db`, matching unified HEAD). This is
  static-gate evidence only: the two real-browser webauthn tests remain `EXPLICIT_SKIP` there, and real-service
  gates stay PENDING/BLOCKED.
- Final unified-tree verification: full 11-gate exit 0 (Node 24.22.2 / npm 11.19.1, `NODE_NO_WARNINGS=1`);
  OCR Delegation Mode final verdict PASS / 0 findings after four integration defects were found and fixed
  (Phase 1 dropped from trunk, duplicate `createDoctorInputs`, nodePath leak into offline snapshot,
  config-form metadata shape). Evidence `.superpowers/sdd/cce/review-unified-integration.txt` (gitignored).

## BLOCKED 纠偏基线（2026-11-30, `21b1d0d`）
- 用户规则：重新审计仓库真实状态，不沿用历史 BLOCKED 结论；按「实现/环境/外部资源/用户授权」四类重分类；
  七大重点功能逐项七维拆解；状态标记统一为 `NOT_IMPLEMENTED`/`IMPLEMENTED`/`LOCAL_TESTED`/
  `CONTRACT_TESTED`/`INTEGRATION_TESTED`/`REAL_SERVICE_PENDING`/`REAL_SERVICE_VERIFIED`/
  `BLOCKED_BY_USER_AUTHORIZATION`。
- 纠偏结论：公共 CLI opt-in 接线、Batch 真实执行器、分发安装体系 = **实现阻塞（本轮实施）**，不是外部资源阻塞。
  真实 npm WebAuthn challenge、真实 KeePassXC passkey 读取/签名、真实 Stage/OIDC、npm 公开发布才需资源/授权。
- 交付：`project-context/docs/2026-11-30-blocked-breakdown.md`（审计 + 七功能七维表 + Phase A/B/C/D）；
  `docs/public-file-allowlist.txt` 同步 +1。Commit `21b1d0d`（本地 ahead 1）。
- 用户随后确认：两条路线都要（KeePassXC passkey 半自动 + OIDC Trusted Publisher 无人值守）；可提供含 passkey 的
  KDBX 条目、已启用 Browser Integration、disposable npm 包、测试 GitHub repo；授权仅限 disposable 包真实写。
  具体资源标识尚未给出；Phase C 真实验收保持 `REAL_SERVICE_PENDING`，不伪造。

## Phase A-1 — 公共 CLI realExec opt-in（`phase-a/local-wiring`）
- 目标：把已集成测试过的 `createRealNpmPtyRunner` 接到 `exec --`，以显式 opt-in 启动真实本地 npm 进程；
  默认仍为 recording stand-in（fail-closed）。范围仅限 catalog 中 supported 只读形状，不触及 Registry 认证。
- 实现：
  - `src/npm-exec.ts`：`NpmExecRequest.executionMode?: 'recorded' | 'real-local'`（默认 recorded）；
    `NpmExecSuccess.verification` 扩展为 `'mock-or-contract-only' | 'real-local-process'`；
    `NpmExecLauncher.kind` 扩展为 `'pty-stub' | 'real-pty'` + `verified: boolean`；
    real-local 模式注入 `real-pty`/`verified:true` launcher 与诚实 note；`real-local` + `manual-only` 组合 fail-closed。
  - `src/exec-edge.ts`：`ExecRouteOptions { realExec?, realRunnerFactory? }`；`createExecRouteContext` 增加第 4 参数；
    显式注入 runner 仍优先（向后兼容）。
  - `src/cli.ts`：`NPM_PASSKEY_REAL_EXEC=1` 开边界，其他值缺省 recording。
  - `src/npm-pty-runner.ts`：`rejectReason` 接受 `pty-stub`/`verified:false` 与 `real-pty`/`verified:true`，
    `shell` 等仍拒绝；全部 secret/config/brokerAutomation 不变。
- 测试：新增 `test/contract/cli-real-exec.test.ts`（5 用例：真实工厂注入+证据标签、catalog-only 强制、
  secret argv/env fail-closed、默认 recording、help 诚实）；新增 `test/integration/cli-real-exec.integration.test.ts`
  （`NPM_PASSKEY_CLI_REAL_EXEC_INTEGRATION=1` 时经 `runCli` 真跑 `npm --version`，本地 opt-in 通过）。
- 证据边界：`verification=real-local-process` 明确表示「真实本地 npm 进程，catalog 只读形状」，
  **不是** Registry 认证/passkey ceremony/authenticated write；`manualGate=PENDING` 保持。
- 全量 11-gate：11 pass / 0 fail（Node 24.22.2 / npm 11.19.1）。

## Passkey 认证架构对齐（2026-11-30, 用户方向修正）
- 用户核对官方文档后的结论：npm 2FA 以 Security Key/WebAuthn 为主，已停止新开 TOTP 并淘汰旧 TOTP；
  KeePassXC 2.8.0 通过 KeePassXC-Browser（`Enable Passkeys`）提供 Passkey；KeePassXC 签名必须弹确认窗口，
  官方**没有**无头签名 API。验收必须用真实 npm 账号 + 真实 KeePassXC Passkey，TOTP/Mock/Virtual Authenticator
  都不能替代。
- 按用户点名的五个模块建立新架构：`NpmChallengeObserver`（观察/校验真实 `authUrl`/`doneUrl`）、
  `BrowserAuthAdapter`（系统 Chrome/Edge 调度，拒绝 bundled Chromium）、`KeePassXCPasskeyProvider`
  （真实 KDBX passkey，**无程序化签名方法**）、`WindowsUIAutomationAdapter`（可选实验，默认关闭，
  显式标注 `weakensHumanConfirmation` / `notOfficialKeePassApi`）、`AuthenticationBroker`（状态机 + 恢复，
  不伪造 token、不静默重试）。
- 规格：`project-context/specs/passkey-authentication-architecture-spec.md`（含流程图、证据边界、状态目标）。
- 测试：`test/contract/passkey-auth-architecture.test.ts` 8/8 通过（观察失败关闭、浏览器 URL/源校验、
  provider 无 sign 方法、UIA 默认关闭+披露、Broker 完整链路 + 4 类终态失败无重试、
  注入异常转 fail-closed 结果、Broker 注入异常转 ERROR 终态）。
- OCR 门禁：Non-DSH local `ocr` v1.14.4 Delegation Mode，5/5 reviewable 代码文件审查；
  4 处 async 异常处理 finding（browser port / confirmation gate / UIA driver / webOtp receiver 抛异常会绕过
  fail-closed 结果与状态机）已修复，重审 0 findings；证据 `.superpowers/sdd/cce/review-passkey-architecture.txt`。
- 全量 11-gate：11 pass / 0 fail（Node 24.22.2 / npm 11.19.1）。
- Commit：`7ed935c`（本地 `phase-a/local-wiring`，尚未 push）。
- 状态：五模块全部 `CONTRACT_TESTED`；真实 npm challenge = `REAL_SERVICE_PENDING`；真实 KDBX passkey 确认 =
  `BLOCKED_BY_USER_AUTHORIZATION`。不把 UIA 自动化操作确认窗口包装成官方无头签名能力。

## Phase A-2 — auth passkey CLI 接线（`phase-a/local-wiring`）
- 目标：把五模块 `AuthenticationBroker` 接到公共 CLI，默认 fail-closed，不冒充真实服务验收。
- 实现：
  - `src/auth-passkey-edge.ts`：异步 edge 运行 broker，默认 empty challenge source + blocked browser port +
    manual-only confirmation gate + no token receiver；真实适配器仅可通过程序化 edge API 注入，
    不被 CLI 自行选择。
  - `src/commands.ts`：新增 `auth passkey` available 命令与纯渲染路由；所有字段 redact；
    默认状态停在 user-action gate（exit 4），不把 contract-only 结果冒充成功。
  - `src/cli.ts`：`runCli` 异步化并完整捕获 edge/route 异常；`buildRouteContext` 异步化；
    所有直接调用测试点已加 `await`。
- 测试：`test/contract/auth-passkey-route.test.ts` 4/4（默认 fail-closed、help 诚实不声称真实服务、
  注入 real-service deps 到 COMPLETED、注入异常转 ERROR 终态）；opt-in 真实进程集成 PASS。
- CLI 实测输出：`state=ERROR / evidence=contract-only / tokenReceived=false / challenge.status=absent /
  realServiceGate=PENDING`，无真实 challenge、browser、KeePassXC、Registry 或 token 路径。
- OCR 门禁：Non-DSH local `ocr` v1.14.4 Delegation Mode，3/3 reviewable 代码文件审查；
  1 处 async 异常处理 finding（`runCli` 的 `await buildRouteContext` / `routeCommand` 在 try 块外，
  异常会以 rejected promise 逃逸）已修复，重审 0 findings；证据 `.superpowers/sdd/cce/review-auth-passkey-cli.txt`。
- 全量 11-gate：11 pass / 0 fail（Node 24.22.2 / npm 11.19.1）。
- Commit：`f691f33`（本地 `phase-a/local-wiring`，尚未 push）。

## Phase A-3 — Batch executor CLI opt-in 接线（`phase-a/local-wiring`）
- 目标：把 bounded batch executor 接到公共 CLI，默认 PENDING；只有显式 opt-in 才执行 catalog 支持的只读形状，写操作一律人工门控，不伪造 Registry 认证写。
- 实现：
  - `src/batch-executor.ts`（上一 commit `7c1940b`）：bounded `OperationExecutor`，只执行 `status === 'supported' && riskClass === 'read-only' && batchable === true` 的 catalog 形状；写/破坏性/unsupported/non-batchable 全部 policy-block；`<package>` 占位符解析；runner 异常与失败结果转 `failed`。
  - `src/scheduler-edge.ts`：抽取 `prepareBatchRun()` 共享批准与持久化准备逻辑（失败即零写入，含 schema 创建）；新增异步 `createBatchRunWithExecutorContext()`，用 `BatchScheduler` 驱动注入的 executor，reconcile 边界 fail-closed（`applied:false`）；报告 `realExecution=recorded-process|local-process`、`writes=0`、`manualGate=PENDING`。
  - `src/cli.ts`：`batch run` 默认仍走 PENDING facade；`NPM_PASSKEY_BATCH_EXEC=1` 显式 opt-in 走 bounded executor；再叠加 `NPM_PASSKEY_REAL_EXEC=1` 时选择真实本地 PTY runner，否则 recording runner。executor 仅由 CLI composition root 注入，scheduler-edge 不自行选择。
  - 文档：`README.md` CLI 矩阵与 P0 表格、`docs/feature-status.md` Batch execution 行更新为 opt-in 状态与证据边界；`docs/public-file-allowlist.txt` 加入新契约测试。
- 测试：`test/contract/batch-exec-cli.test.ts` 4/4（默认 PENDING 零写入、opt-in recorded 驱动 executor、real-local 仅报 local-process 不暗示认证写、缺 approval fail-closed）；`test/contract/batch-executor.test.ts` 5/5（上一 commit）。
- 全量 11-gate：11 pass / 0 fail（Node 24.22.2 / npm 11.19.1，`NPM_PASSKEY_SKIP_REAL_BROWSER=1`、`NPM_PASSKEY_CLI_REAL_EXEC_INTEGRATION=1`）。
- OCR 门禁：Non-DSH local `ocr` v1.14.4 Delegation Mode，2/2 reviewable 代码文件审查，0 findings；证据 `.superpowers/sdd/cce/review-batch-exec-cli.txt`。
- 安全边界：无 Registry authentication、无 passkey ceremony、无 authenticated write；`writes=0` 且 `manualGate=PENDING` 贯穿两条路径；本地参考 HTML/未跟踪文件未纳入审查与提交。
- Commit：`132085d`（本地 `phase-a/local-wiring`，尚未 push）。

## Phase B — Stage-first 与 Registry 读适配（`phase-a/local-wiring`）
- 目标：为已完成的 Stage workflow 核心（postcondition verifier / staged-artifact read-back）补上真实边界实现，覆盖 staged → approve → read-back 形状；写操作仅限授权 disposable 包，默认不接入公共 CLI。
- 事实核对：本机 npm 11.19.1 确认支持 `npm stage publish/list/view/approve/reject/download`；`publish`/`approve`/`reject` 无 `--json`（stage id 需 fail-closed 解析），`list`/`view`/`download` 支持 `--json`。
- 实现：`src/stage-cli-adapter.ts` 实现 `StageBoundary` + `RegistryBoundary`，通过注入的 `NpmProcessRunner` 委派全部进程/网络副作用；secret argv/env 在进程创建前阻断；写操作需 `allowWrites` opt-in + disposable 包白名单；`reject` 额外需 `disposableReject` 且先 inspect 绑定目标包；JSON 标量/数组/对象输出 fail-closed 解析；非 sha256 integrity / 无 digest / 写后 stage id 不可判定 → UNKNOWN_OUTCOME 风格错误；证据标签只描述 runner 模式，绝不暗示 Registry 认证或 passkey ceremony。
- 复用：workflow 已有 `verifyRegistryPostconditions`（version + dist-tag + tarball digest 三重校验，unavailable→UNKNOWN，mismatch→POSTCONDITION_MISMATCH，无自动重试）与 `readBackStageArtifact`（approve 前 digest 校验），本阶段未改动核心逻辑。
- 测试：`test/contract/stage-cli-adapter.test.ts` 12/12；全量 11-gate 11 pass / 0 fail（Node 24.22.2 / npm 11.19.1）。
- OCR 门禁：Non-DSH local `ocr` v1.14.4 Delegation Mode，1/1 reviewable 代码文件；2 处 finding（runner 异常未包装成 fail-closed；reject 未绑定 disposable 白名单）已修复，重审 0 findings；证据 `.superpowers/sdd/cce/review-stage-cli-adapter.txt`。
- 证据边界：adapter 是程序化 seam，**未被公共 CLI 默认选择**；真实 npm stage CLI / Registry 读、以及公共 CLI adapter route 仍 PENDING，需用户提供的 disposable 包 + 授权账号进入 Phase C 验收。
- Commit：`2e4dc3f`（本地 `phase-a/local-wiring`，尚未 push）。

## Phase B — OIDC Trusted Publisher bounded workflow writer（`phase-a/local-wiring`）
- 目标：把 `workflow generate` 从只输出 YAML 扩展到 bounded 文件写入，保持 stage-only OIDC 权限与真实发布门 PENDING，禁止越权。
- 实现：`src/workflow-writer.ts` 通过注入的 `WorkflowWriteBoundary` 写盘；目标校验仅允许 `.github/workflows/` 下单个安全 `.yml`/`.yaml` basename（拒绝绝对路径、反斜杠、NUL、`..`、嵌套目录、normalize 变化、非 YAML）；写前用 `checkGeneratedWorkflow` 二次 fail-closed 校验；已存在文件需 `overwriteExisting` opt-in；fs boundary 解析限定在仓库根目录内并拒绝 escape；默认 recording，零 fs mutation。
- CLI opt-in：`NPM_PASSKEY_WORKFLOW_WRITE=1` + `NPM_PASSKEY_WORKFLOW_PATH`，由 cli composition root 注入 fs boundary；`src/workflow-edge.ts` 暴露 `workflowWriteOptionsFromEnv`；`WorkflowResult.writeResult` 可选渲染，默认输出完全不变。
- 证据边界：写入产物仍是 `generated-template-only`，`realWrite=FILESYSTEM` 仅指本地文件写入，绝不表示 Actions run 或真实 OIDC publish；`realOidcPublishGate` 持续 PENDING/manual。
- 测试：`test/contract/workflow-writer.test.ts` 8/8；全量 11-gate 11 pass / 0 fail（Node 24.22.2 / npm 11.19.1）。
- OCR 门禁：Non-DSH local `ocr` v1.14.4 Delegation Mode，4/4 reviewable 代码文件；1 处 dead-code finding（未引用的 `workflowTargetFromDir` helper）已移除，重审 0 findings；证据 `.superpowers/sdd/cce/review-workflow-writer.txt`。
- Commit：`d89f1d6`（本地 `phase-a/local-wiring`，尚未 push）。

## Phase D — npm 分发安装体系（`phase-a/local-wiring`）
- 目标：让项目成为可安装、可运行的 npm CLI，同时保持公开发布为用户授权阻塞。
- 实现：
  - `package.json`：新增 `bin`（`npm-passkey-publisher` → `./dist/cli.js`）、`files` 白名单（`dist/`、`README.md`、`LICENSE`）、`build`（`tsc -p tsconfig.build.json`）与 `prepack`（`npm run build`）；保持 `private: true`。
  - `tsconfig.build.json`：仅编译 `src/**/*.ts`，`rootDir=src` / `outDir=dist` / `noEmit=false`，排除 test/scripts/dist。
  - `src/cli.ts`：首行加 `#!/usr/bin/env node`（check-license 仅断言包含 SPDX，第 2 行保留）；直接执行判定由脆弱的 `.endsWith('cli.ts')` 收紧为 `/cli\.(?:ts|js)$/`，使编译产物 `dist/cli.js` 可自执行，同时库导入（如测试）不触发。
- 验证（手工 + 契约）：`npm pack`（prepack 自动构建）产物含 `dist/cli.js`、无 src/test；本地安装 + 全局安装（隔离 prefix）均生成可运行 bin，`--help` 与只读命令正常执行；`test/contract/distribution.test.ts` 7/7。
- 全量 11-gate：11 pass / 0 fail（Node 24.22.2 / npm 11.19.1）。
- OCR 门禁：Non-DSH local `ocr` v1.14.4 Delegation Mode，3/3 reviewable 文件审查，0 findings；证据 `.superpowers/sdd/cce/review-distribution.txt`。
- 证据边界：`dist/` 被 `.gitignore` 忽略且被 public-hygiene 禁止模式拦截，不会进入 tracked 文件；package 保持 `private: true`，公共发布仍为用户授权阻塞；node-pty/playwright 为已声明运行时依赖。
- Commit：`7db29bf`（本地 `phase-a/local-wiring`，尚未 push）。

## PR #20 — phase-a/local-wiring → main（已推送并开 PR）
- 分支 `phase-a/local-wiring` 已 push 到 `origin`，共 15 个提交（相对 `origin/main`）。
- PR：https://github.com/Swcmb/npm-passkey-publisher/pull/20
  - base `main` / head `phase-a/local-wiring`，状态 OPEN，mergeable=MERGEABLE。
  - hosted CI `gates` 在 `ubuntu-latest` 与 `windows-latest` 运行中（run 46343380792）。
- 本次合并内容：Phase A-1 realExec opt-in、五模块 passkey 架构、`auth passkey` CLI、batch executor 接线、Stage/Registry adapter、OIDC workflow writer、npm 分发安装体系。
- 证据边界不变：真实 npm WebAuthn / KeePassXC passkey / Registry 读回 / Stage 生命周期 / OIDC 真实发布仍 PENDING 或用户授权阻塞，代码层不冒充已验证。
- hosted CI run 46343453143：`gates (ubuntu-latest)` pass 1m2s、`gates (windows-latest)` pass 1m21s，两 OS 全绿。
- **已合并**：PR #20 MERGED @ `b5d340b`（merge commit），远程分支 `phase-a/local-wiring` 已删除，仓库仅保留 `main`。

## Phase C — 真实 passkey 发布端到端验收（REAL_SERVICE_VERIFIED，2026-11-30）

首个真实 passkey 门控发布。发布对象：`dsh-session-json-exporter@1.0.0`（来自 https://github.com/Swcmb/dsh-session-json-exporter），账号 `ianwusb`。

### 前置真实值（全部对活服务核实，非假设）
- `npm whoami` → `ianwusb`；`npm profile get` → `tfa.mode = auth-and-writes`（由用户从 `auth-only` 改为 `auth-and-writes`）。
- 隔离库 `.workbuddy/passkey-test/test-passkey.kdbx`（keyfile-only，git-ignored）+ `test-db.keyfile`。
- passkey 条目：分组 `KeePassXC-Browser Passkeys` / 标题 `npm（通行密钥）`，UUID `b21d4651-8a92-47b2-8ff8-03857cc95c48`。
- 条目属性 `KPEX_PASSKEY_RELYING_PARTY` = `www.npmjs.com`。
- 浏览器：系统 **Edge**，已与 KeePassXC-Browser 配对。

### 代码缺陷修复（commit `4a23fd9`）
- 契约常量原为 `rpId: 'npmjs.com'`（可注册域），真实 passkey 携带的是有效主机 `www.npmjs.com`，导致所有真实断言在 `rp-id-mismatch` 处 fail-closed。
- 改为 `www.npmjs.com`：`WEBAUTHN_CONTRACT`、`WEBAUTHN_EXPECTED`、auth self-test 观测值；contract/unit/security/integration/webauthn-contract 全套同步。
- `NPM_LAUNCHER_ALLOWED_ORIGINS` 原本已是 `https://www.npmjs.com` + `https://registry.npmjs.org`，无需改动。
- 全量 11-gate PASS（unit 419 / contract 271 / integration 31 / security 204 / webauthn-contract 9 / phase-gates 4 / e2e 47）。

### 端到端真实执行记录
| 阶段 | 观测 |
| --- | --- |
| `npm stage publish --tag latest --access public` | stage id `bded0105-7ce8-41cd-8174-20a5b0798f6e`，shasum `341690537cc40b5cb477535bccb94d6f7846a567`，access `public`；**此步未触发挑战** |
| stage 期间 Registry | 暴露占位版 `0.0.0-stage`，`latest` 指向它——**不是**目标版本 |
| `npm stage approve <id>`（管道，无 TTY） | `EOTP`，`authUrl`/`doneUrl` 被打码为 `***`，立即抛错 |
| `npm stage approve <id>`（真实 ConPTY） | 打印完整挑战 `https://www.npmjs.com/auth/cli/7ef0adb4-1a2a-4cd8-b39c-19c5b056224d`，阻塞在 `Press ENTER to open in the browser...` |
| 浏览器 | 系统 Edge 打开 authUrl → KeePassXC-Browser 弹窗 → 用户在桌面端确认 passkey |
| 结果 | `Staged package bded0105-... approved and published successfully.` exit 0 |
| Registry 读回 | `version=1.0.0`、`dist-tags={"latest":"1.0.0"}`、`integrity=sha512-lMwuhBok4FheZ83InxsgEGBnJ5LEGmbjMGmhZ9PEhSKHdzaGASCkbqmgQ63rZL+diAZ/3cb1vJOSqTZzQDUdMw==` |
| 安装验证 | `npm install dsh-session-json-exporter@1.0.0` → `.bin/dsh-session-json` 生成；对真实 V4 zstd session 导出 5 个事件成功 |

### 两条对 npm 11.19.1 源码核实的机制结论
1. **npm 的 web OTP 必须看到 TTY**：`lib/utils/auth.js` 的 `otplease()` 首行 `if (!process.stdin.isTTY || !process.stdout.isTTY) throw err`。管道下 `authUrl` 永远到不了浏览器，且错误被打码——这正是本项目 `createRealNpmPtyRunner()`（node-pty + Worker + Atomics）存在的理由，普通 `spawn` 无法完成此流程。
2. **打码来自 `@npmcli/redact` 的 UUID 匹配器**，不是 secret 匹配器：`redact()` 应用 `matchers.UUID.pattern` → `***`，而 authUrl 路径段正是 UUID。该 URL 不是机密，一次性且绑定待执行的 stage 动作。

### 证据边界（不夸大）
- 真实通过的是 **npm CLI + 本项目 PTY 边界 + 系统 Edge + 真实 KeePassXC passkey** 这条链路。
- 本项目**自己的** `auth passkey` CLI 路由仍是 fail-closed（空挑战源、阻断浏览器端口、manual-only gate、无 token 接收器），尚未接线到真实挑战源与浏览器端口。
- `doneUrl` 轮询由 npm 自己完成，不是本工具。
- `src/stage-cli-adapter.ts` 仍是程序化 seam，未被公共 CLI 默认选中。
- OIDC Trusted Publisher 无人值守发布仍未执行。

## Phase E — Stage adapter 接入公共 CLI（只读 opt-in，REAL_SERVICE_VERIFIED，2026-11-30）

### 目标与结论
把此前仅作程序化 seam 的 `src/stage-cli-adapter.ts` 接入公共 CLI，但**只开放只读**路径，写路径继续 fail-closed。

- `NPM_PASSKEY_REAL_STAGE=1` opt-in：`stage list` / `stage inspect` 走真实本地 npm（`npm stage list --json` / `npm stage view <id> --json`），经 `createStageCliAdapter({ runner: createRealNpmPtyRunner(), executionMode:'real-local', allowWrites:false })`；`allowWrites:false` 使 approve/reject/publish 全被拒绝，任何写不可达。
- 未开启 opt-in：保持 recording/trapping stand-in（行为与既有一致）。
- `stage approve`/`stage reject` 仍 recording-only + trapping；写操作唯一可行路径是 `auth challenge -- stage approve|reject <id>`（真实验证见 Phase C）。

### 实现要点
- `src/cli.ts`：`realStageDeps()` 统一构造只读 adapter（消除两分支重复）；`buildRouteContext` 仅在 `NPM_PASSKEY_REAL_STAGE=1` 时注入，其余缺省 recording。
- `src/stage-edge.ts`：`createStageList/InspectRouteContext` 接受注入的 `stageBoundary`；`executionMode` 由 `resolveExecutionMode` 依 boundary 存在性推导（显式 override 优先），避免真实读取被误标为 recording。
- `src/commands.ts`：`StageResult` 新增 `executionMode`，渲染 `executionMode=...`；help effects 披露只读 opt-in 与「写仍为手动门」。
- `src/npm-pty-runner.ts`：worker PTY 加 `useConptyDll:true`，拆除不再 fork `conpty_console_list_agent`（`AttachConsole failed` 崩溃），真实读取后 stderr 干净。

### 真实执行记录（本工具自身 CLI）
```
NPM_PASSKEY_REAL_STAGE=1 node dist/cli.js stage list
→ STAGE LIST RECORDING RESULT: state=LISTED exitCode=0
  executionMode=real-local, records=0, realWrite=NONE, EXIT=0，stderr 空
NPM_PASSKEY_REAL_STAGE=1 node dist/cli.js stage inspect nonexistent-stage-id
→ state=FAILED exitCode=1（诚实的只读失败，未崩溃）
node dist/cli.js stage list
→ executionMode=recording（缺省）
```

### 测试与门禁
- 新增 `test/contract/cli-real-stage.test.ts`（hermetic：真实 adapter + 注入假 runner 走 edge/workflow/渲染，7 用例）；新增 `test/integration/cli-real-stage.integration.test.ts`（默认优雅跳过，`NPM_PASSKEY_CLI_REAL_STAGE_INTEGRATION=1` 才真跑）。
- 调整 `test/security/stage-cli-security.test.ts` 的 effects 断言：只读 opt-in 是真实只读，非写。
- 全量 11-gate 全绿：lint / typecheck / unit 419 / contract 307 / integration 32 pass + 4 skip / security 204 / webauthn 9 / phase-gates 4 / e2e 47 / check:license / check:public-hygiene。
- OCR 门禁：Non-DSH local `ocr` v1.14.4，默认 Delegation Mode（provider 未配置，`ocr review` 报无 LLM 端点，按规则由当前会话模型评审），审查 4/4 reviewable 源文件 + 5 个测试/文档文件；0 critical / 0 high / 0 medium / 0 low（自审发现 2 处质量项已在提交前修复：cli 重复构造 adapter → `realStageDeps()`；executionMode 漏标风险 → boundary 推导兜底）。

### 证据边界（不夸大）
- 真实通过的是**只读** `npm stage list/view`；这不代表 Registry 认证或 passkey ceremony。
- approve/reject **写**仍不经公共 CLI（`allowWrites:false` 阻断），必须走 `auth challenge --`。
- ① 把 broker 接线到 `auth challenge` 已在 Phase C 完成（真实 reject 走通）；② OIDC 无人值守发布在 Phase F 已被真实执行验证到 runner 层，精确阻塞点见下。

### Commit
`29ef034` feat(stage): opt-in real read-only stage list/inspect via NPM_PASSKEY_REAL_STAGE

## Phase F — OIDC 无人值守发布：端到端真实执行与两个真实缺陷修复（2026-11-30）

目标：把 ② 从「侦察完成、假设 BLOCKED」推进到「真实推送到 GitHub、真实 runner 执行、拿到决定性失败证据」，并如实标注边界。

### 侦察推翻原阻塞判断
- `Swcmb/npm-passkey-publisher-test` 实际**已存在**（`isEmpty:true`、PRIVATE、无默认分支），`gh` 已登录 `Swcmb` 且有 `repo` scope，SSH 克隆空仓库成功 → ② 不因授权阻塞，可直接推进。
- `npm whoami` = `ianwusb`；`npm-passkey-publisher-test` 在 registry 未占用（E404）。
- `npm 11.19.1` 自带 `npm trust github|gitlab|circleci|list|revoke`，**Trusted Publisher 可全程 CLI 配置**，无需网页点击。
- 真实 action SHA（`git ls-remote` 核实）：`actions/checkout@v4`=`11d5960a326750d5838078e36cf38b85af677262`，`actions/setup-node@v4`=`49933ea5288caeca8642d1e84afbd3f7d6820020`。

### 真实执行链（全部为本工具自身 CLI，`node dist/cli.js`）
1. 测试仓库初始化：写最小 `package.json` / `index.js` / `README.md` / `.gitignore`，提交并推送 `main`。
2. `NPM_PASSKEY_WORKFLOW_INPUT=... NPM_PASSKEY_WORKFLOW_WRITE=1 NPM_PASSKEY_WORKFLOW_PATH=.github/workflows/stage-publish-oidc.yml workflow generate` → `state=generated-template-only`、`realWrite=FILESYSTEM`、`mode=written`，9 项静态检查全 pass。
3. `gh workflow run stage-publish-oidc.yml` → run `46370837956`，真实执行 **12s**（不再是 0s 解析失败）。

### 发现并修复两个真实缺陷

**缺陷 1（阻断 CLI 配置）：`--browser=false` 前置破坏位置参数解析**
- 现象：`auth challenge -- trust github <pkg> ...` 报 `npm error Unknown positional argument: <pkg>`。
- 根因：`npm trust github` 声明 `static positionals = 1`（`lib/commands/trust/github.js`）。本工具在 `src/npm-pty-stream.ts` 把 `--browser=false` **前置**注入（`['--browser=false', ...args]`），npm 把该 flag 计入位置参数，真实包名被挤出。
- 验证：`npm --browser=false trust github <pkg> ...` 失败；`npm trust github <pkg> ... --browser=false` 成功；`--yes` 前置同样失败、后置成功 → 是位置问题，不是 flag 本身。
- 修复：改为**追加**（`[...args, '--browser=false']`）。对无位置计数的 `publish`/`stage publish` 语义不变，对有计数的 `trust *` 修复。
- 回归：`test/contract/npm-pty-stream.test.ts` 断言更新为后置，并新增「positional-count command keeps its operands adjacent」用例（14/14 pass）。

**缺陷 2（阻断真实运行）：生成的 step 名含第二个 `: `，YAML 解析失败**
- 现象：GitHub run `conclusion=failure`、**0 job**、耗时 0s；`gh run view` 提示「This run likely failed because of a workflow file issue」；`workflow_dispatch` 不被识别（dispatch API 422）；workflow 显示名回退成**文件路径**而非 `stage-publish-oidc`。
- 根因：生成器输出 `- name: Pinned action step 1: actions/checkout`。plain（未加引号）YAML 标量不能含 `: `，否则被读成嵌套 mapping，整份文档解析失败。**此前 8 项静态检查全部 pass，因为检查器只看 `uses:`/`permissions:`/`secrets:` 等模式，没有检查整体 YAML 形状。**
- 修复双管齐下：
  1. 生成器改为 `- name: Pinned action step N (actions/<repo>)`（括号替代冒号）。
  2. 新增 fail-closed `checkYamlSafety`（第 9 项检查）：每行必须是 `key: value`、注释、或合法非空序列项（`- main`）；未加引号的 plain 标量禁止含 `: `（嵌套 mapping 陷阱）与 ` #`（注释陷阱）；mapping 层级的裸标量直接拒绝；允许 block scalar 指示符（`|`/`>`）与已加引号的值。
- 独立验证：用真实 `js-yaml` 解析产物 → 显示名 `stage-publish-oidc`、`on=[workflow_dispatch]`、3 steps、`permissions={contents:read,id-token:write}`、两个 pinned SHA 正确。
- 回归：unit 新增 2 用例（逐行 YAML 形状断言 / step 标签安全性）；security 新增 2 用例（用 `: ` 形式重构旧缺陷必须被 `policyBlock` + `field=yamlText` 拒绝；裸标量必须被拒）。
- 修复后重推 → 显示名变回 `stage-publish-oidc`、`workflow_dispatch` 可 dispatch、run 真实执行 12s。

### 真实 runner 的决定性证据（run 46370837956，commit 2989e88）
```
Set up job                                  success
Pinned action step 1 (actions/checkout)     success   <- SHA pin 生效
Pinned action step 2 (actions/setup-node)   success   <- SHA pin 生效
Stage publish via native npm OIDC           failure
Post Pinned action step 2                   skipped
Post Pinned action step 1                   success
```
stage publish 步骤真实输出：
```
npm notice package: npm-passkey-publisher-test@0.1.0
npm notice shasum: 30615c65709cfc9cfd38feba3eb0c81cc5e9d00e
npm notice integrity: sha512-gb4ku43Y6fUXz[...]EYIsyROci7sCw==
npm error code ENEEDAUTH
npm error need auth You need to authorize this machine using `npm adduser`
##[error]Process completed with exit code 1.
```
→ workflow 结构、SHA pin、`id-token: write` 权限、npm 打包全部真实成功；唯一缺口是 **registry 侧还没有该包的 Trusted Publisher 记录**。

### 根因定位（npm 11.19.1 源码，`lib/utils/oidc.js`）
`oidc()` 在检测到 `GITHUB_ACTIONS` + `ACTIONS_ID_TOKEN_REQUEST_URL/TOKEN` 后，`POST /-/npm/v1/oidc/token/exchange/package/<pkg>` 用 GitHub id-token 换 registry token；**exchange 失败只 `log.verbose` 后静默返回 `undefined`**，publish 随后走普通认证路径 → `ENEEDAUTH`。所以「有 id-token 但无信任记录」的可见表现就是 ENEEDAUTH，而非明确的 OIDC 错误。
- 端点实测（本机 curl，无效 token）：`HTTP 401 {"message":"OIDC token exchange error - unauthorized"}` → 端点真实存在且 fail-closed，确认失败点就在 exchange 授权，而非端点缺失。

### Trusted Publisher 配置的真实阻塞形态
`npm trust github npm-passkey-publisher-test --file stage-publish-oidc.yml --repo Swcmb/npm-passkey-publisher-test --allow-stage-publish`
- `--dry-run` 全通过（参数/仓库/workflow/权限均正确，明确提示 `Two-factor authentication is required`）。
- 真实执行（经本工具 `auth challenge --`，修好缺陷 1 之后）：
  - `state=BROWSER_DISPATCHED`、`browser.ok=true`、authUrl 已派发到系统 Edge；
  - npm 进入 doneUrl 轮询（spinner），但浏览器页面未被任何 npm 网页会话完成确认；
  - 最终 `npm error 404 Not Found - GET https://registry.npmjs.org/-/v1/done?authId=***`（不是超时，是 authId 从未被消费）。
- 复核两个 authId 的 done 端点均 `HTTP 404`。
- 结论：CLI 侧本工具已把 challenge 观测、派发、轮询全部走通；**卡点是 npmjs.com 网页端的 WebAuthn 确认必须由已登录的 npm 网页会话在浏览器内完成**，这一步无法由本工具代替（工具明确设计为「不伪造 assertion、不捕获 token」）。

### 状态标注（严格按证据）
| 项目 | 状态 | 依据 |
| --- | --- | --- |
| workflow 生成 + 9 项静态检查 | REAL_SERVICE_VERIFIED | 本机真实生成，js-yaml 真实解析通过 |
| workflow 写入 `.github/workflows/` 有界路径 | REAL_SERVICE_VERIFIED | `realWrite=FILESYSTEM` + `gh` 可见 |
| 推送 GitHub + workflow 被正确解析 | REAL_SERVICE_VERIFIED | 显示名 `stage-publish-oidc`、`workflow_dispatch` 可 dispatch |
| GitHub-hosted runner 执行 workflow | REAL_SERVICE_VERIFIED | run 46370837956，12s，pinned steps 皆 success |
| npm OIDC Stage publish 成功 | **BLOCKED_BY_USER_AUTHORIZATION** | `ENEEDAUTH`；exchange 需 registry 侧 Trusted Publisher |
| Trusted Publisher（CLI 配置） | **BLOCKED_BY_USER_AUTHORIZATION** | authUrl 已派发，但 npmjs.com 网页 WebAuthn 确认需用户完成 |

→ ② 从「假设阻塞」推进为「**真实执行 + 精确阻塞点 + 完整因果链**」：不再是「仓库/权限没准备好」，唯一剩余动作是用户在自己的 npm 网页会话里完成一次 WebAuthn 确认（或等效地在该包的 npm 设置页添加 Trusted Publisher）。

### 测试与门禁
- 11-gate 全绿：lint / typecheck / unit **421** / contract **308** / integration **32 pass + 4 skip** / security **206** / webauthn **9** / phase-gates **4** / e2e **47** / check:license ok / check:public-hygiene ok。

### 证据边界（不夸大）
- `npm stage publish` 在 runner 上**没有**成功；不得表述为「OIDC 发布已跑通」。
- Trusted Publisher **没有**建立；`npm trust list` 仍返回 `EOTP`。
- workflow 文件自身带 `GENERATED TEMPLATE ONLY` 注释，且 `realOidcPublishGate` 恒为 `PENDING/manual`——这是产物契约，不因真实运行而改变。
- ~~包在 registry 仍未被占用（E404）~~ **该表述已在 Phase G 被推翻**：`stage publish` 真实成功后 registry 上出现 `0.0.0-stage` 占位版，包已被创建。

## Phase G — 真实 Stage 写入：staged → approve 全链路（2026-11-30）

目标：补上 Phase F 遗留的「approve 路径未由本工具真实驱动」缺口，并核实「包不存在」是否是 OIDC `ENEEDAUTH` 的根因。

### 真实 stage publish（本工具驱动，无需 2FA）
`NPM_PASSKEY_REAL_CHALLENGE=1 node dist/cli.js auth challenge -- stage publish`
- 首次失败：`npm error code EUSAGE / Automatic provenance generation not supported for provider: null`。
  - 根因：探针包 `package.json` 里 `publishConfig.provenance: true`。provenance 只能由 CI/OIDC provider 生成，本地执行必然拒绝。**这是使用者会真实踩到的坑**，已记录。
- 移除该字段后：`state=NO_CHALLENGE_REQUIRED`、`npm.exitCode=0`、真实拿到 stage id `be20b4ed-4678-4c4a-bbad-a2fe0bbf7687`。
- 与 npm 源码契约一致：`stage publish` 本身不挑战 2FA，2FA 延后到 approve。

### 真实回读（本工具只读适配器）
- `NPM_PASSKEY_REAL_STAGE=1 stage list` → `records=1`，`stageId=be20b4ed-…`，`status=validating`。
- `NPM_PASSKEY_REAL_STAGE=1 stage inspect be20b4ed-…` → `state=INSPECTED`，`message=...was inspected through the native command and the result was verified`。
- 二次读取时 `status` 由 `validating` → `staged`（registry 异步验证完成）。

### registry 侧的真实写入证据（推翻 Phase F 的 E404 判断）
- `npm view npm-passkey-publisher-test version` → `0.0.0-stage`
- `npm view npm-passkey-publisher-test` → `Temporary package placeholder for staged publishing`，`maintainers: ianwusb`，`dist.tarball` / `shasum=ce85508d…` / `integrity=sha512-4pt/nIez…`
- `dist-tags` → `{"latest":"0.0.0-stage"}`
→ **stage publish 是真实 Registry 写入**：包已被真实创建。首轮「包未被占用（E404）」的表述至此失效，Phase F 文档已修正。

### 真实 stage approve（本工具驱动，需 passkey）
`NPM_PASSKEY_REAL_CHALLENGE=1 node dist/cli.js auth challenge -- stage approve be20b4ed-… --yes`（执行两次）
- 两次均为：`state=BROWSER_DISPATCHED`、`browser.ok=true`、authUrl 成功派发到系统 Edge（实测 Edge 进程启动时间吻合）；
- 两次均以 `npm error 404 Not Found - GET /-/v1/done?authId=***` 结束，对应 authId 的 done 端点复核均为 `HTTP 404`。
- 判定：与 Trusted Publisher 是**同一个失败形态**——工具侧观测/派发/轮询全部正常，缺的是浏览器里由人完成的 WebAuthn 确认（authUrl 有效期短，未在窗口内完成即作废）。
- 副产物：`stage list` 仍为 `records=1`、`status=staged`，说明 approve 未被半提交，状态诚实。

### 状态标注（严格按证据）
| 项目 | 状态 | 依据 |
| --- | --- | --- |
| `auth challenge -- stage publish` | **REAL_SERVICE_VERIFIED** | exit 0，真实 stage id，registry 出现 `0.0.0-stage` |
| Stage 只读回读（list/inspect） | **REAL_SERVICE_VERIFIED** | `records=1`、`state=INSPECTED`、status 异步推进 |
| `auth challenge -- stage approve` | **BLOCKED_BY_USER_AUTHORIZATION** | authUrl 已派发，done 端点 404，需人在浏览器完成 passkey |
| Trusted Publisher 建立 | **BLOCKED_BY_USER_AUTHORIZATION** | 同上形态 |
| OIDC Stage publish | **BLOCKED_BY_USER_AUTHORIZATION** | 依赖上两项 |

### 发现的使用者陷阱（已记录）
`publishConfig.provenance: true` 只在 CI/OIDC provider 下成立；本地 `stage publish` 会直接 `EUSAGE`。探针包已移除该字段，OIDC workflow 里的 `--provenance` 仍保留（CI 场景正确）。

### 测试与门禁
本轮为真实外部服务取证，未改源码；11-gate 维持上一提交状态（lint / typecheck / unit 421 / contract 308 / integration 32+4skip / security 210 / webauthn 9 / phase-gates 4 / e2e 47 / license / public-hygiene）。

## Phase H — OIDC 无人值守发布：REAL_SERVICE_VERIFIED（2026-11-30）

Phase G 建立的 Trusted Publisher 让这条链路具备跑通条件，本轮把它真正跑通了。

### 关键突破：Trusted Publisher 真实建立
`NPM_PASSKEY_REAL_CHALLENGE=1 node dist/cli.js auth challenge -- trust github npm-passkey-publisher-test --file stage-publish-oidc.yml --repo Swcmb/npm-passkey-publisher-test --allow-stage-publish --yes`
→ `state=COMPLETED`、`npm.exitCode=0`、`browser.ok=true`，npm 输出：
```
Trust configuration created successfully for npm-passkey-publisher-test with the following settings:
type: github
id: fd179543-dcfc-496e-843c-d56d7998105b
file: stage-publish-oidc.yml
repository: Swcmb/npm-passkey-publisher-test
permissions: stage publish
```
→ 这一步**由本工具的 `auth challenge --` 全程驱动**（观测 authUrl → 派发系统 Edge → npm 自行轮询 doneUrl），最终在用户于浏览器完成 passkey 确认后成立。
（注：`npm trust list` 自身也需 2FA，直接被 `EOTP` 挡住，属正常现象，不作为「未建立」的证据。）

### 三次 run 逐层剥开的真实阻塞（每一层都是不同性质的原因）
| run | 结果 | npm 报错 | 含义 |
| --- | --- | --- | --- |
| 46372532304 | failure | `ENEEDAUTH` | 无 Trusted Publisher，OIDC token 交换失败 |
| 46376848544 | failure | `E422 ... Unsupported GitHub Actions source repository visibility: "private"` | Trust 已生效，OIDC 交换**成功**；但 provenance 要求源仓库 public |
| 46376974799 | failure | `E409 Cannot stage previously published version "0.1.0"` | provenance **校验通过**；仅版本号已被本地那次 stage 占用 |
| **46377122358** | **success** | — | 版本提到 `0.1.1` 后完全跑通 |

中间两次失败的日志里已出现决定性证据：`Signed provenance statement with source and build information from GitHub Actions` 与 `Provenance statement published to transparency log: https://search.sigstore.dev/?logIndex=…`。

### 成功的真实证据（run 46377122358，commit 97cae3e）
7 个 step 全 `success`（含两个 pinned action step）。stage 步骤日志：
```
npm notice Staging to https://registry.npmjs.org/ with tag latest and public access
npm notice stage Signed provenance statement with source and build information from GitHub Actions
npm notice stage Provenance statement published to transparency log: https://search.sigstore.dev/?logIndex=4187106976
+ npm-passkey-publisher-test@0.1.1 (staged with id 81aff3ba-0b54-4dae-a69e-c26e49e41432)
npm notice stage package npm-passkey-publisher-test@0.1.1 has been staged with tag latest
```

### 闭环回读（本工具独立验证，非同一进程）
- `NPM_PASSKEY_REAL_STAGE=1 stage list` → `records=2`：
  - `81aff3ba-…@0.1.1 status=validating` ← **OIDC workflow 产出**
  - `be20b4ed-…@0.1.0 status=staged` ← 本地 `auth challenge` 产出
- `NPM_PASSKEY_REAL_STAGE=1 stage inspect 81aff3ba-…` → `state=INSPECTED`，`...was inspected through the native command and the result was verified`

→ 由 GitHub-hosted runner 通过 **native npm OIDC**（无 `NPM_TOKEN`、无长寿命 token）产出的 stage，被本工具的只读适配器独立读到并验证。

### 结论：② 从 BLOCKED 转为 REAL_SERVICE_VERIFIED
`npm stage publish --provenance` 在 GitHub-hosted runner 上经 native OIDC **成功**，provenance 已签名并上 sigstore 透明日志，产物被本工具回读确认。这是无人值守 OIDC 发布的完整真实链路。

### 两点必须如实标注的限制
1. **provenance 要求源仓库 public**（registry 侧硬约束，`E422`）。private 仓库在 `--provenance` 下无法发布，这是平台规则而非本工具缺陷；测试仓库已为此改为 public。
2. **stage publish 只是「暂存」**：真实版本号仍需 `npm stage approve` 才对外可见。OIDC 产出的是 staged 记录（`0.1.1`，`status=validating`），registry 上对外版本仍是 `0.0.0-stage` 占位。要把 `0.1.1` 真正发布出去，仍需一次 approve（passkey），这一步本轮未完成。

### 状态标注（最终）
| 项目 | 状态 |
| --- | --- |
| Trusted Publisher（CLI 建立） | **REAL_SERVICE_VERIFIED** |
| OIDC token 交换 | **REAL_SERVICE_VERIFIED** |
| provenance 签名 + sigstore 透明日志 | **REAL_SERVICE_VERIFIED** |
| GitHub-hosted runner `npm stage publish` | **REAL_SERVICE_VERIFIED**（run 46377122358 success） |
| 本工具回读 OIDC 产物 | **REAL_SERVICE_VERIFIED**（`81aff3ba-…@0.1.1`） |
| `npm stage approve`（把 staged 变成已发布） | **BLOCKED_BY_USER_AUTHORIZATION**（authUrl 需人在浏览器实时确认） |

---

## Phase I — 补齐 Stage 只读面：`npm stage download`（2026-11-30）

目标：npm 11.19.1 的原生 Stage 子命令中，`list`/`view` 已接线（Phase E），`publish`/`approve`/`reject` 是写入（走 `auth challenge --` 手动门）。剩下的唯一原生**只读**子命令 `stage download` 尚未接线。它无需 2FA（实测），且能让人在花费一次 passkey 审批之前，先核对暂存 tarball 的精确字节元数据（integrity/shasum/size/entryCount）。本轮把它补齐，使 Stage 只读面完整。

### 关键事实（实测，非假设）
- `npm stage download <id> --json` 输出**单键对象**（key=包名），value 含 `name/version/filename/size/unpackedSize/shasum/integrity/files[]/entryCount/bundled`。
- 该命令**不需要 2FA**：与 `stage list`/`stage view` 同为只读，直连 registry。
- tarball 字节由 npm 写入**其自身 PTY cwd**（本工具 `createRealNpmPtyRunner` 固定用 `TEMP`）；本工具只解析 JSON 元数据，**不读取 tarball 字节**，并如实披露这一点。

### 实现（纯读、fail-closed、opt-in）
- `stage-boundaries.ts`：新增 `StageDownloadDescriptor` 类型与 `StageBoundary.download(stageId)`。
- `stage-workflow.ts`：新增状态 `DOWNLOADED`（exit 0）与 `runStageDownloadWorkflow`；边界失败→`FAILED`(exit 1)；畸形 descriptor→`FAILED`；结果携带 `download` 字段。
- `stage-cli-adapter.ts`：`download()` 调 `npm stage download <id> --json`，用 `parseDownloadDescriptor` 校验单键信封与必填 name/version/filename，其余字段可选。
- `stage-edge.ts`：新增 `createStageDownloadRouteContext`，`buildStageReport` 渲染 `download:` 行；真实只读 evidence 标注包含 `download`。
- `cli.ts`：`stage download <id>` 受 `NPM_PASSKEY_REAL_STAGE=1` 门控（与 list/inspect 同款）。
- `commands.ts`：新增 `stage download` 命令目录项；`StageOperation` 增加 `'download'`。
- 两个内联 `StageBoundary` 实现（`stage-edge` 录制版、`publish-edge` 陷阱版）与 `test/fakes/strict-stage-boundaries.ts` 全部补齐 `download`。

### 真实端到端证据（本工具自身，非 fake）
```
$ NPM_PASSKEY_REAL_STAGE=1 node dist/cli.js stage download 81aff3ba-0b54-4dae-a69e-c26e49e41432
STAGE DOWNLOAD RECORDING RESULT: state=DOWNLOADED exitCode=0
executionMode=real-local
download: packageName=npm-passkey-publisher-test packageVersion=0.1.1 filename=npm-passkey-publisher-test-0.1.1.tgz size=903 integrity=sha512-wfjMKEGpqvyn7c091H7k06tMuQuJzgNLB9HKRkEPJY0s7bUo+vjwA84HXmV/jtPqQPz9ny6c6L6ecwIhb3bmoA== shasum=c8a48ff443dc8b89f8c8d4bb6d875eb2d66adb92 entryCount=3
realWrite=NONE
```
`shasum=c8a48ff…` 与 `stage list` 中该 stage 记录的 `shasum` 完全一致 → 证明读到的是同一份真实暂存 tarball 元数据。

### 门控关闭时的诚实边界
默认（`NPM_PASSKEY_REAL_STAGE` 未设）走录制边界：`executionMode=recording`、`download` 为固定的 `recording-only-package@0.0.0-recording` 占位，绝不冒充真实读取。

### 状态标注
| 项目 | 状态 |
| --- | --- |
| `stage download <id>`（只读元数据） | **REAL_SERVICE_VERIFIED**（`81aff3ba-…@0.1.1`，元数据与 `stage list` 一致） |
| tarball 字节落盘读取 | 不实现（npm 写入其自身 cwd；本工具只解析 JSON 元数据），如实披露 |

### 独立审查（Delegation Mode）发现并修复的真实缺陷
`ocr` provider 未配置，按 `rules/open-code-review.md §4` 走 **Delegation Mode**（本会话模型评审，engine=delegate）。审查 7 个源文件 diff 时发现一处真实副作用泄漏：

- **缺陷**：`cli.ts` 用 `isStageWithId('download')` 复用通用匹配器，`inspect/approve/reject` 有注册的裸别名（`inspect <id>` 等），但 `download` **没有**注册裸别名。该匹配器同时接受裸形 `download <id>`，于是裸形会在 `NPM_PASSKEY_REAL_STAGE=1` 下先构建真实下载上下文（spawn 真实 npm 进程）、再被 `routeCommand` 以 UNKNOWN COMMAND 拒绝 —— 未注册的形状产生了真实副作用。
- **修复**：新增 `isStageDownload`，只匹配规范形 `stage download <id>`（3 token 且非 help）。裸形 `download <id>` 不再构建任何上下文，直接走未知命令。
- **回归测试**：`test/contract/stage-cli-contract.test.ts` 新增用例，断言 `stage download <id>` 正常路由、裸 `download <id>` 必为 UNKNOWN COMMAND 且不出现 `STAGE DOWNLOAD`。
- 实测：`NPM_PASSKEY_REAL_STAGE=1 node dist/cli.js download <id>` → `UNKNOWN COMMAND: download`，零下载；`stage download <id>` → 仍真实成功。

其余审查结论（全部 pass）：解析器 fail-closed（单键信封、必填 name/version/filename、非 JSON→unavailable，绝不半成功）；只读无写路径；redaction 覆盖 download 各字段；stub 恒真实执行、陷阱边界不可达；未引入 `as unknown as` 等类型后门。

### `npm stage approve` 复测（2026-11-30，限时 60s，如实记录）
命令：`NPM_PASSKEY_REAL_CHALLENGE=1 NPM_PASSKEY_CHALLENGE_BROWSER=edge NPM_PASSKEY_CHALLENGE_TIMEOUT_MS=60000 node dist/cli.js auth challenge -- stage approve 81aff3ba-…`
```
state=BROWSER_DISPATCHED
challenge.authUrl=https://www.npmjs.com/auth/cli/dee815d1-4201-4b17-af76-7b97be119ccd
browser.ok=true  (dispatched to system Edge)
npm.exitCode=124  (60s 窗口内无人完成 WebAuthn 确认，npm 轮询 doneUrl 超时)
```
结论不变：工具侧 observe + dispatch 正常（拿到真实 authUrl、派发到系统 Edge 成功）；唯一缺失是**人在浏览器内实时完成 passkey 确认**，这无法被自动化（KeePassXC 无程序化签名 API；伪造被规范禁止）。因此 `npm stage approve`（把 staged 的 `0.1.1` 变成对外可见版本）维持 **BLOCKED_BY_USER_AUTHORIZATION**。这是本轮唯一需要用户亲自完成的动作。

---

## Phase J — `npm stage approve` 真实完成：staged `0.1.1` 转为对外发布（2026-11-30，REAL_SERVICE_VERIFIED）

Phase I 的唯一阻塞项是「需要人在浏览器实时完成 passkey 确认」。本轮用户在系统 Edge 内亲自完成了一次真实 KeePassXC passkey 确认，`npm stage approve` 由此从 `BLOCKED_BY_USER_AUTHORIZATION` 转为 **REAL_SERVICE_VERIFIED**。这是整条「stage → approve(passkey) → Registry 回读」链路的最后一个缺口。

### 真实端到端证据（本工具自身 CLI，非 fake）
```
$ NPM_PASSKEY_REAL_CHALLENGE=1 NPM_PASSKEY_CHALLENGE_BROWSER=edge NPM_PASSKEY_CHALLENGE_TIMEOUT_MS=240000 \
    node dist/cli.js auth challenge -- stage approve 81aff3ba-0b54-4dae-a69e-c26e49e41432
state=COMPLETED
challenge.authUrl=https://www.npmjs.com/auth/cli/15d0c18b-4ccc-4334-8107-6decc69457be
browser.ok=true  (dispatched to system Edge: C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe)
npm.exitCode=0
npm output tail: "Staged package 81aff3ba-0b54-4dae-a69e-c26e49e41432 approved and published successfully."
```
工具侧 observe（真实 PTY 拿到 authUrl）+ dispatch（派发系统 Edge）+ npm 自轮询 doneUrl 全部正常；**人在 Edge 页面用 KeePassXC passkey 确认**后 npm exit 0，与 Phase I 的结构完全一致——唯一变化就是这一次窗口内确实有人完成了确认，从而 `state` 从 `BROWSER_DISPATCHED`（超时 124）变为 `COMPLETED`（exit 0）。

### 独立 Registry 回读（不采信 npm 自身口供，直连 registry 核对）
| 回读项 | Registry 实际值 | 与 approve 前对比 |
| --- | --- | --- |
| `npm view <pkg> version` | `0.1.1` | approve 前是占位 `0.0.0-stage`，现已推进到 `0.1.1` |
| `npm view <pkg> dist-tags` | `{ latest: "0.1.1" }` | `latest` 指向已发布版本 |
| `npm view <pkg>@0.1.1 dist.integrity` | `sha512-wfjMKEGpqvyn7c091H7k06tMuQuJzgNLB9HKRkEPJY0s7bUo+vjwA84HXmV/jtPqQPz9ny6c6L6ecwIhb3bmoA==` | **与 Phase I `stage download 81aff3ba` 读到的 tarball 摘要逐字节一致** |
| `npm view <pkg>@0.1.1 dist.shasum` | `c8a48ff443dc8b89f8c8d4bb6d875eb2d66adb92` | **与 `stage list` 中该 stage 记录的 shasum 一致** |
| 本工具 `NPM_PASSKEY_REAL_STAGE=1 stage list` | `records=1`（只剩 `be20b4ed-…@0.1.0`） | `81aff3ba-…` 已从 staged 列表消失＝已转为正式版本 |

**字节级吻合的意义**：approve 前后 tarball 的 `integrity`/`shasum` 完全一致，证明 `npm stage approve` **没有重新打包**——approve 发布的正是 Phase I `stage download` 核对过的那份暂存产物。no-repack 契约在真实服务上成立。

### 状态标注
| 项目 | 状态 |
| --- | --- |
| `npm stage approve <id>`（staged→对外发布，passkey 门） | **REAL_SERVICE_VERIFIED**（`81aff3ba-…@0.1.1`，`state=COMPLETED`、`npm.exitCode=0`、Registry 回读逐字节一致） |
| stage → approve(passkey) → Registry 回读 全链路 | **REAL_SERVICE_VERIFIED**（闭环） |
| approve/reject 的写操作自动派发（无人工确认的无人值守） | 仍 **manual-gated**：passkey 确认必须由人在浏览器完成，KeePassXC 无程序化签名 API，伪造被规范禁止。本次是用户在 Edge 内亲自确认完成的，不是工具自动完成 |

### 边界披露
- 本次 approve **仍是人工确认路径**：工具负责 observe authUrl + 派发系统 Edge + 让 npm 自轮询 doneUrl，但「按 passkey」这一步由**用户本人在浏览器内完成**。工具没有、也做不到自动完成 WebAuthn 断言。
- `stage approve` 的**写自动化**（无人值守 approve/reject）依旧维持 manual-gate；本轮只证明了在人工确认下整条链路真实可通，且 Registry 回读与 approve 前产物字节一致。
- `be20b4ed-…@0.1.0` 仍处于 staged（未被本轮触碰），保持原状。
