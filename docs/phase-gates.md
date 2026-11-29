# Phase gates — npm-passkey-publisher

This checklist records the current implementation evidence and the remaining exit conditions for the seven delivery phases. It is subordinate to the source code and test results: update this document when implementation or evidence changes.

## Evidence vocabulary

- **Local:** behavior measured in the reference developer environment.
- **Contract:** behavior verified against injected fakes, recording runners, or trapping boundaries.
- **Real:** behavior observed against the actual external service or application.
- **PENDING:** the required real evidence has not been produced.

A green contract test does not satisfy a real-service gate. Do not promote a phase to complete based on mocks, local recording output, or generated configuration.

## Current baseline

The public repository is on the **main** branch. The inspected source baseline was commit **7c939686b3fdbbdcffd773658d0aafb6f78956e0** (2026-11-29). The repository is public and the main branch is present remotely.

Reference environment recorded in the project documentation: Windows 11 x64, Node.js v24.22.2, npm 11.19.1. KeePassXC CLI was not found on PATH, no Playwright runtime was installed, and no real browser/Registry/npm account challenge was run.

The current source tree has no **.github/workflows** directory. Pull-request CI is not configured. Test suites and local verification commands are defined in **package.json**; maintainers must run them locally until CI is added.

## Phase 1 — Environment Inspector

| Item | Current state |
|---|---|
| Implemented | Configuration validation, doctor snapshot aggregation, compatibility-evidence schema, and offline benchmark |
| Main files | `src/config.ts`, `src/doctor.ts`, `src/doctor-edge.ts`, `src/doctor-benchmark.ts` |
| Tests | `test/unit/doctor.test.ts`, `test/unit/config*.test.ts`, `test/integration/doctor.integration.test.ts` |
| Evidence | Local benchmark plus unit/integration contracts |
| Missing | The public doctor path does not actively probe executable paths, installed versions, KeePassXC, browser, or Registry; it consumes supplied observations |
| Exit gate | Real bounded environment probes with source/timestamp evidence, timeout behavior, and Windows integration tests |
| Status | PARTIAL — local snapshot logic exists; full environment inspection gate is PENDING |

The recorded 5-second doctor target is an assumption, not an accepted performance requirement. The measured offline snapshot benchmark does not measure external probes.

## Phase 2 — Headless WebAuthn proof of concept

| Item | Current state |
|---|---|
| Implemented | Pure injected ceremony model, fixed origin/RP/credential contract, challenge freshness/uniqueness checks, and cleanup behavior |
| Main file | `src/webauthn-bridge.ts` |
| Tests | `test/webauthn-contract/webauthn-bridge.test.ts`, `webauthn-gate.test.ts`, `webauthn-validation.test.ts` |
| Evidence | Contract only |
| Missing | No installed Playwright runtime, connected Chromium authenticator, real signature operation, KeePassXC Passkey integration, or real npm challenge |
| Exit gate | A separately authorized real npm WebAuthn challenge succeeds using the intended credential and expected Origin/RP ID; negative cases fail safely |
| Status | NOT COMPLETE — real WebAuthn gate is PENDING |

If the real challenge cannot be completed, keep automated Passkey support disabled. Do not substitute a virtual/test authenticator result for proof of real KeePassXC interoperability.

## Phase 3 — npm Authentication Broker

| Item | Current state |
|---|---|
| Implemented | Provider inventory, challenge classification, secret-input policy, npm command catalog, and recording process-runner contract |
| Main files | `src/auth.ts`, `src/challenge-router.ts`, `src/keepass-adapter.ts`, `src/npm-exec.ts` |
| Tests | Authentication, KeePass adapter, challenge router, npm execution, and corresponding security/contract tests |
| Evidence | Contract only |
| Missing | KeePassXC CLI is not connected to a real test database; public `exec` does not start a real npm process; PTY/ConPTY and real `otplease`/browser-opener behavior have not been tested |
| Exit gate | Real KeePassXC test plus authenticated npm child process with TTY semantics, secret redaction, and a disposable account |
| Status | PARTIAL — policy and adapter contracts exist; production authentication broker gate is PENDING |

Unknown challenge kinds must continue to fail closed. No provider fallback may be introduced merely to make a real test pass.

## Phase 4 — Command Catalog and Batch Engine

| Item | Current state |
|---|---|
| Implemented | Version-2 command catalog, manifest hashing, risk classification, capability validation, SQLite-backed scheduler state, serialization rules, and reconciliation model |
| Main files | `src/npm-exec.ts`, `src/manifest.ts`, `src/capability.ts`, `src/scheduler.ts`, `src/scheduler-state.ts`, `src/scheduler-store.ts` |
| Tests | Catalog/manifest contracts, scheduler unit/security tests, and scheduler restart integration test |
| Evidence | Contract and local persistence tests |
| Missing | Only three exact npm command shapes are marked supported for the injected runner; 21 catalog entries remain unsupported. Public `batch run` creates a durable local run record only; real scheduler execution is programmatic-only. There is no live Registry reconciliation adapter |
| Exit gate | Public CLI executes approved operations through real adapters, survives interruption, reconciles Registry outcomes, and avoids blind retries |
| Status | PARTIAL — planning and state model exist; real command and batch execution gate is PENDING |

The catalog has three contract-supported shapes: `npm --version`, `npm view <package> version`, and `npm whoami`. These are not evidence of a real npm process or real Registry session.

## Phase 5 — First Publish and Stage

| Item | Current state |
|---|---|
| Implemented | Local package preflight, candidate digest model, Stage workflow state machine, approval summary, and postcondition-mismatch handling |
| Main files | `src/preflight.ts`, `src/preflight-boundaries.ts`, `src/stage-workflow.ts`, `src/stage-boundaries.ts`, `src/placeholder-evidence.ts`, `src/evidence-gate.ts` |
| Tests | Preflight, Stage contract/security/integration tests, and `test/phase-gates/stage-gates.test.ts` |
| Evidence | Contract only |
| Missing | Stage and Registry boundaries record/refuse operations; no real Stage publish, list, download, approve, reject, or Registry read-back exists. First-publish placeholder behavior and no-repack byte identity have not been proven against current npm behavior |
| Exit gate | Current official evidence for placeholder/no-repack behavior plus a real disposable-package Stage lifecycle with Registry read-back |
| Status | NOT COMPLETE — all real Stage/write gates are PENDING |

An unavailable post-write read-back must remain `UNKNOWN_OUTCOME`. Never retry, rollback, or republish automatically after an uncertain outcome.

## Phase 6 — Trusted Publisher and OIDC

| Item | Current state |
|---|---|
| Implemented | Trust policy workflow, conflict handling, stage-only constraints, OIDC template generation, and static workflow policy checking |
| Main files | `src/trust-workflow.ts`, `src/trust-boundaries.ts`, `src/trust-evidence.ts`, `src/oidc-workflow.ts` |
| Tests | Trust and OIDC unit, contract, and security tests |
| Evidence | Contract and local static checks |
| Missing | Trust boundaries are recording/trapping; no live Trust discovery/mutation exists. OIDC generation returns a template string; it does not write a workflow file or start Actions. No real OIDC publish exists |
| Exit gate | Real Trust configuration and a GitHub-hosted OIDC Stage publish verified by Registry read-back |
| Status | PARTIAL — local policy/template logic exists; real Trust/OIDC gates are PENDING |

The generator requires caller-supplied reviewed full Action SHAs. Do not invent SHAs or report a generated template as a successful OIDC setup.

## Phase 7 — Coverage, Distribution, and Hardening

| Item | Current state |
|---|---|
| Implemented | CLI command registry, generated help, read-only status/verify, docs-truth test, command-coverage tests, source/license and public-hygiene checks |
| Main files | `src/commands.ts`, `src/status-workflow.ts`, `src/status-edge.ts`, documentation and test suites |
| Evidence | Local and contract tests; documentation consistency test |
| Missing | Token/package/profile/owner/team/organization command shapes remain unsupported or planned. No package `bin`, build/release pipeline, GitHub Actions CI, or cross-platform integration evidence exists |
| Exit gate | Explicit supported command coverage, installable distribution, CI, and declared-platform verification |
| Status | PARTIAL — command/docs hardening exists; production coverage and distribution gates are PENDING |

## Overall gate ledger

| Gate | Current evidence |
|---|---|
| Local CLI and configuration | Implemented and locally testable |
| Local package preflight and manifest planning | Implemented and contract-tested |
| Scheduler persistence/state model | Implemented and tested through injected boundaries |
| KeePassXC integration | PENDING real CLI/database test |
| Passkey/WebAuthn | PENDING real npm challenge |
| npm process/authentication | PENDING real child-process/TTY test |
| Registry and Stage writes | PENDING real disposable-package lifecycle |
| Trusted Publisher | PENDING real Trust configuration |
| OIDC | PENDING GitHub-hosted publish and Registry verification |
| CI | Not configured |
| Distribution | Not implemented |
| Git remote | Public `main` branch exists; docs work is maintained separately for review |

## Rules for updating this document

1. Link every status change to the exact source file, test, commit, or sanitized real-service evidence.
2. Record the evidence class: local, contract, or real.
3. Keep missing real-service evidence PENDING.
4. Update README and `docs/feature-status.md` in the same documentation change when a phase status changes.
5. Never promote a phase to complete because a mock, stub, recording boundary, or generated template passed.
