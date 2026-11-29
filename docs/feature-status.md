# Feature status

This page describes the behavior present in the repository, not the eventual product specification. “Available” in CLI help means the command has a local or recording implementation. It does not mean the command is production-ready or connected to npm.

## Status vocabulary

| Label | Meaning |
|---|---|
| Implemented locally | The local command or workflow logic exists and can be exercised without a real external service |
| Contract-tested | An injected fake, recording runner, or trapping boundary verifies the expected contract |
| PENDING real gate | A separately authorized real-service test has not been completed |
| Unsupported | The exact command shape is rejected by the managed execution boundary and has no automated side effects |
| Planned | The command family is declared but has no implementation |

## Capability matrix

| Capability | Repository behavior | Evidence status | Remaining work |
|---|---|---|---|
| CLI registry and help | 44 visible command shapes are registered and routed | Local + contract | Keep README matrix synchronized with generated help |
| Setup and config validation | Writes validated non-secret local JSON and validates configuration | Local + contract | Add guided setup only when the configuration model is stable |
| Doctor | Offline snapshot by default; opt-in bounded local version probes (node/npm/KeePassXC CLI/chrome/git) with 5s timeout, no shell, no network, no credential access | Local + integration | Real-service verification remains out of scope; Registry/auth probes still pending |
| Status and verify | Reads local persisted state and reports missing external evidence as PENDING/unknown | Local + contract | Connect real postcondition and evidence sources |
| Auth provider inventory | Lists provider types and runs a local challenge-classifier self-check | Local + contract | Connect provider implementations and real npm challenge flow |
| KeePassXC | Injectable read-only adapter and secure-input policy are modeled | Contract only | Run real CLI against an isolated test KDBX; verify unlock and approved field reads |
| Passkey / WebAuthn | Origin, RP ID, challenge freshness, credential identity, and cleanup rules are modeled with injected dependencies | Contract only; real gate PENDING | Integrate a supported browser/authenticator path and pass a real npm WebAuthn challenge |
| npm exec | Exact command catalog and output-redaction policies exist; public route uses a recording runner | Contract only | Implement a real child-process runner with TTY/PTY/ConPTY semantics and real npm tests |
| Native npm catalog | Three exact read-only shapes are contract-supported; 20 catalog entries are unsupported | Contract only | Verify upstream behavior and add one command shape at a time |
| Package scan and preflight | Local metadata, Git remote comparison, dry-run pack, candidate evidence, and fail-closed checks | Local + contract | Connect live Registry availability and retain evidence provenance |
| Batch planning | Manifest validation, canonical hashing, risk classification, and dry-run reports | Local + contract | Add user-facing approval review and manifest-bound authorization lifecycle |
| Batch execution | Scheduler state machine and SQLite-backed persistence exist; public CLI run creates a local run record only | Contract / programmatic boundary | Wire a real executor into the public CLI and test interruption/reconciliation with a sandbox Registry |
| Publish | Frozen candidate and digest-aware workflow logic exist | Contract only; real gate PENDING | Connect npm publish/Stage APIs through the verified npm CLI and verify Registry read-back |
| Stage | List/inspect/approve/reject workflows enforce summaries and confirmations through recording/trapping boundaries | Contract only; real gate PENDING | Connect actual Stage discovery, download, approval, and rejection; prove placeholder and no-repack behavior first |
| Trusted Publisher | Conservative Trust workflow and stage-only policy are modeled through recording boundaries | Contract only; real gate PENDING | Verify actual npm Trust discovery and stage-only configuration against a disposable package |
| OIDC workflow | Generates a local stage-only template (`npm stage publish --provenance`, plus `--access public` for scoped packages) from caller-supplied reviewed Action SHAs; static checks reject any direct `npm publish` | Local + contract; real gate PENDING | Write the reviewed file, add CI validation, and complete a real GitHub-hosted OIDC Stage publish with the separate manual maintainer 2FA approval |
| Token, package, profile, ownership, team, organization management | Command families are declared but unsupported | Unsupported / planned | Verify current npm CLI evidence, define risk and confirmation policy, implement and test individual shapes |
| Distribution | CLI is invoked through the repository npm script; package is marked private and has no public bin/release setup | Not implemented | Decide release model, add build/bin/package validation, and publish only after real gates pass |
| Continuous integration | `.github/workflows/ci.yml` runs the full local gate (lint, typecheck, 7 test suites, license, public-hygiene) on push/PR across `ubuntu-latest` and `windows-latest` with Node 24.22.2; real GitHub Actions runs succeeded on both OSes (runs 46237881571, 46238063628, 46238575189) | Integration-tested (real GitHub Actions runs on ubuntu-latest and windows-latest) | Real npm Registry/OIDC gates remain PENDING |
| Cross-platform support | Linux (`ubuntu-latest`) and Windows (`windows-latest`) are covered by the CI full gate; macOS is still unmeasured | Local + integration (GitHub Actions) | Add macOS and supported Windows-version integration coverage |

## Exact npm command catalog

The managed npm execution catalog is version 2. It declares 23 entries with 24 exact argument shapes: three entries are marked supported for contract execution (`npm --version`, `npm view <package> version`, and `npm whoami`), and 20 are unsupported. “Supported” refers to the injected process-runner contract, not a real npm process or real Registry call.

The full command/effect matrix is maintained in the README and checked against the source catalog by `test/contract/docs-truth.test.ts` and `test/contract/command-coverage.test.ts`. Unsupported shapes must continue to fail closed until each is supported by current upstream evidence and dedicated tests.

## Release-readiness statement

The repository is not yet an end-to-end npm authentication or publishing product. Do not use it against production accounts or packages. No real Passkey assertion, real KeePassXC unlock, real authenticated npm process, real Stage write, real Trust mutation, or real OIDC publish is evidenced by the current test suite.

See [architecture.md](architecture.md) for the as-built boundaries, [roadmap.md](roadmap.md) for the ordered implementation work, and [phase-gates.md](phase-gates.md) for the evidence required to change a PENDING status.
