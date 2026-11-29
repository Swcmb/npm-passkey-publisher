# Phase gates — npm-passkey-publisher

> Provenance: this checklist mirrors the phase definitions in SPEC.md
> ("Phase order and MVP boundary"); SPEC.md is authoritative. Update both
> together when a phase contract changes.

Checklist of the seven approved delivery phases (SPEC.md "Phase order and MVP
boundary"). Each phase records its entry condition, its exit evidence pointer
(real commits and test suites), and the downstream behavior on failure.

Evidence labels: `local` = measured on the reference environment; `contract` =
verified by mock/injected-boundary tests; `real` = observed against the real
external service. Real-service gates that have not run are listed as PENDING
and are never inferred from contract evidence.

Reference environment for `local` evidence: Windows 11 (win32 10.0.26100,
x64), Node.js v24.22.2, npm 11.19.1. Test-suite counts at the time of this
checklist: unit 341, contract 178, security 162, integration 19, webauthn 9,
phase-gates 4, e2e 47 — all green (`npm run test:*`, exit 0). The growth from
the earlier baseline (unit 306, contract 76, security 101, e2e 8) reflects the
C-1..C-14 CLI coverage work: each command edge added contract/security/e2e
cases while keeping every real-service write behind a PENDING manual gate.

---

## Phase 1 — Environment Inspector

| Item | Content |
| --- | --- |
| Entry condition | Approved specification and available local workspace. |
| Exit evidence | `src/doctor.ts`, `src/doctor-edge.ts`, `src/doctor-benchmark.ts`; tests `test/unit/doctor.test.ts`, `test/unit/config*.test.ts`, `test/integration/doctor.integration.test.ts`; measured baseline via `npm run benchmark:doctor` (2026-11-28: sample_count=50, median_ms=0.0264, p95_ms=0.0812, min_ms=0.0206, max_ms=0.6077, threshold "assumed 5s - NOT YET ACCEPTED", manual-windows-gate PENDING). Commits: 574bc17 (feat doctor), 2b8ef99 (fix doctor wiring). Evidence labels: doctor/status readiness states `contract`; measured baseline `local`. |
| Downstream failure | Any required component reported inaccurately blocks Phase 2 and release claims. |
| Status | Automated evidence green. PENDING: maintainer acceptance decision on the 5-second latency threshold (measurements exist; no acceptance recorded). |

## Phase 2 — Headless WebAuthn PoC

| Item | Content |
| --- | --- |
| Entry condition | Phase 1 passes; user separately prepares a disposable npm test account/package and an isolated KeePassXC test entry. |
| Exit evidence | `src/webauthn-bridge.ts`; tests `test/webauthn-contract/webauthn-bridge.test.ts`, `webauthn-gate.test.ts`, `webauthn-validation.test.ts` (9 tests, `npm run test:webauthn:contract`). Commits: 309f9d4 (feat webauthn), 84b8730 (fix webauthn). Evidence label: `contract` only. |
| Downstream failure | If the real gate is unavailable or fails, automated Passkey support stays experimental and blocked; Passkey-dependent implementation stops and a revised proposal is requested. Non-Passkey work may proceed only if demonstrably independent and covered by the revised approved plan. |
| Status | Contract evidence green. PENDING: explicitly user-started real npm WebAuthn challenge with sanitized evidence (Origin, RP ID, challenge freshness, credential identity, cleanup). A mock or contract test cannot pass this gate; this phase's real exit is NOT met. |

## Phase 3 — npm Auth Broker

| Item | Content |
| --- | --- |
| Entry condition | Phase 1 passes; automated Passkey paths additionally require Phase 2 to pass. |
| Exit evidence | `src/keepass-adapter.ts`, `src/npm-exec.ts`, `src/challenge-router.ts`, `src/capability.ts`; tests `test/contract/keepass-adapter.test.ts`, `test/contract/challenge-router.test.ts`, `test/contract/npm-exec.test.ts`, `test/security/keepass-adapter-security.test.ts`, `test/security/npm-exec-security.test.ts`, `test/security/challenge-router-security.test.ts`, plus related unit suites. Commits: 48da863 (feat keepass), df4299a (fix keepass), a98699c (feat exec), 9dac298 (fix exec), b129b56 (feat auth routing), 76a299d (fix TOTP secure prompt), c4274f7 (fix user action on missing prompt). Evidence labels: `contract`. |
| Downstream failure | Disable the failing provider path and block dependent commands; never silently select another provider. |
| Status | Provider routing, native npm execution boundary, secure-input boundaries, and unsupported/manual behavior contract-tested. PENDING: real provider evidence (real KeePassXC CLI, real npm session) — each provider labeled by actual evidence only. |

## Phase 4 — Command Catalog + Batch Engine

| Item | Content |
| --- | --- |
| Entry condition | Phase 3 contract boundary passes and supported commands have source evidence. |
| Exit evidence | `src/npm-exec.ts` (catalog v2), `src/manifest.ts`, `src/capability.ts`, `src/scheduler.ts`, `src/scheduler-state.ts`, `src/scheduler-store.ts`; tests `test/contract/npm-command-catalog.test.ts`, `test/contract/manifest-planner.test.ts`, `test/unit/manifest.test.ts`, `test/security/manifest-security.test.ts`, `test/unit/scheduler*.test.ts`, `test/security/scheduler-security.test.ts`, `test/integration/scheduler-restart.integration.test.ts`. Commits: 23d1bd0 (feat catalog), 61ef2c6 (fix catalog), 7a1d178 (feat planner), 6b3cfdf (fix planner), b6994d7 (feat scheduler), ad8510d (fix scheduler). Evidence labels: `contract`. |
| Downstream failure | Stop batch writes; preserve unresolved runs as non-retryable until reconciled. |
| Status | Catalog schema, dry-run semantics, manifest/tarball authorization, serialized writes, durable state, and reconciliation tested. Unsupported entries cannot execute automatically; execution is only possible through the explicitly confirmed manual-only pass-through (exact per-action confirmation required; the fail-closed automatic boundary stays intact). |

## Phase 5 — First Publish + Stage

| Item | Content |
| --- | --- |
| Entry condition | Phase 4 passes and the user supplies a disposable package/Registry test target. |
| Exit evidence | `src/preflight.ts`, `src/preflight-edge.ts`, `src/preflight-boundaries.ts`, `src/stage-workflow.ts`, `src/stage-boundaries.ts`, `src/placeholder-evidence.ts`, `src/evidence-gate.ts`; tests `test/contract/preflight-local-fixture.test.ts`, `test/contract/stage-workflow-contract.test.ts`, `test/unit/preflight*.test.ts`, `test/unit/stage-workflow.test.ts`, `test/security/preflight-security.test.ts`, `test/security/stage-workflow-security.test.ts`, `test/integration/stage-workflow.integration.test.ts`, `test/phase-gates/stage-gates.test.ts` (4 gate tests). Commits: 2ba9a85 (feat preflight), c8236dc (fix preflight), 08e7d9c (feat stage), d3d64b2 (fix stage). Evidence labels: `contract` for all publish-path gates. |
| Downstream failure | Block publish; never retry an unknown outcome blindly. The reported `0.0.0-stage` placeholder behavior is unverified until current official npm documentation/source is checked; if the consequence cannot be verified, stop for user action before the first Stage write. |
| Status | Preflight, immutable candidate tarball, and Stage lifecycle contract-tested; the four phase gates (placeholder block, no-repack block, UNKNOWN_OUTCOME on unavailable read-back, POSTCONDITION_MISMATCH without auto retry/rollback/republish) are green. PENDING: placeholder evidence from current official sources, no-repack contract proof, and a real Stage write with observed Registry read-back under separate user authorization. |

## Phase 6 — OIDC Trust Manager

| Item | Content |
| --- | --- |
| Entry condition | Phase 5 contract path passes and the user configures npm Trusted Publisher for the test package/repository/workflow. |
| Exit evidence | `src/trust-workflow.ts`, `src/trust-boundaries.ts`, `src/trust-evidence.ts`, `src/oidc-workflow.ts`; tests `test/contract/trust-workflow-contract.test.ts`, `test/contract/oidc-workflow-contract.test.ts`, `test/unit/trust-workflow.test.ts`, `test/unit/oidc-workflow.test.ts`, `test/security/trust-workflow-security.test.ts`, `test/security/oidc-workflow-security.test.ts`. Commits: 031a99d (feat trust), 6d0782a (fix oidc checker), eb564ea (feat oidc templates). Evidence labels: `contract` and `local` static checks. |
| Downstream failure | Do not claim OIDC integration; do not create an implicit persistent npm token. The reported two-day first-success window is unverified until current npm policy/source confirms it; record a deadline only if verified. |
| Status | Least-privilege workflow generation with parse-strict, multi-block-aware static security checks is green; Trust discovery is conservative and mutation is stage-only. PENDING: real OIDC Stage publish verifying its Registry postcondition (user-authorized, GitHub-hosted); real Trust configuration. |

## Phase 7 — Coverage + Hardening

| Item | Content |
| --- | --- |
| Entry condition | Prior phases meet their gates or have explicit user-approved exclusions. |
| Exit evidence | `src/commands.ts` registry and the per-command edge facades (`setup`, `auth`, `exec`, `scan`, `batch`, `publish`, `stage`, `trust`, `workflow`, `status`), `src/status-workflow.ts`, `src/status-edge.ts`; tests `test/unit/status-workflow.test.ts`, `test/unit/route.test.ts`, `test/unit/cli.test.ts`, `test/unit/help.test.ts`, `test/contract/cli-help.test.ts`, `test/contract/docs-truth.test.ts`, `test/contract/command-coverage.test.ts`, `test/e2e/status-verify.e2e.test.ts`, `test/e2e/command-coverage.e2e.test.ts`, plus `docs/phase-gates.md` (this checklist), `README.md`, `devnotes/DEVNOTES.md`. Commits: cb6d32e (feat status/verify), 949bf8e (fix status edge), the T-17 documentation commit, and C-1..C-15 on branch `agent/t-1-public-safe-scaffold`. Evidence labels: `contract`, `local`, and documentation review. |
| Downstream failure | Leave unsupported commands explicitly unsupported and block release claims that depend on them. |
| Status | Read-only status/verify with provenance and redacted audit output green; command matrix documented from source and continuously checked against generated help by `test/contract/docs-truth.test.ts`; unresolved real-account gates remain visible in README and this checklist. All 44 visible command shapes are mirrored in the README matrix (26 `available`, 3 `planned`, 15 `unsupported`); no `available` command claims a real remote write. PENDING: all real-service gates listed in README "Experimental gates"; push to the public remote is a user gate and has not been performed. |

---

## Overall gate ledger (AC-18)

| Evidence class | State |
| --- | --- |
| Local measured | doctor benchmark (50 samples, 2026-11-28), test suites on reference environment |
| Contract/mock | all `test:*` suites; provider routing, Stage gates, Trust, OIDC checks |
| Independent review | per-task reviews recorded in the SDD progress log (T-1..T-17 and C-1..C-14 review clean/approved; see `.superpowers/sdd/cce/review-C-*.txt`); whole-branch final review is a separate final gate |
| Real | none yet — every real npm/Passkey/KeePassXC/Registry/OIDC outcome is PENDING and listed as such in README "Experimental gates" |
| Git | local commits recorded on branch `agent/t-1-public-safe-scaffold`; push PENDING (explicit user gate) |
