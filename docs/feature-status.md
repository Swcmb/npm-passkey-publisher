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
| Doctor | Builds an offline snapshot from provided observations; public command performs no external probes | Local + contract | Connect bounded OS, Node/npm, KeePassXC, browser, and Registry probes |
| Status and verify | Reads local persisted state and reports missing external evidence as PENDING/unknown | Local + contract | Connect real postcondition and evidence sources |
| Auth provider inventory | Lists provider types and runs a local challenge-classifier self-check | Local + contract | Connect provider implementations and real npm challenge flow (a TOTP code provider now exists via Authentication Broker; live npm 2FA still PENDING) |
| Authentication Broker (TOTP) | Real KeePassXC→RFC 6238 TOTP code provider: injected read-only adapter, fail-closed `verifiedTotp` gate plus the adapter's own `totp` gate, and `asRouteDependency()` that plugs into `challenge-router` without changing it; RFC 6238 vectors and secret-hygiene are tested | Contract/unit/security tested; real-cli TOTP read + live npm 2FA challenge PENDING | Wire a user-facing opt-in and verify against a live 2FA npm account; real KeePassXC TOTP read still PENDING |
| npm OTP injection bridge | Standalone injected runner launches npm in a PTY, detects the OTP prompt via two independent gates (worker regex + main-thread detector), reads a real RFC 6238 code from the injected broker source on the main thread, and writes it to PTY stdin via `term.write()` so npm's own `otplease()` validates it; one-shot injection, exact-code stdout scrub, code-area zeroing, and fail-closed opt-in/policy gates | Contract/unit/security tested with an injected fake worker; live npm 2FA ceremony, exact npm prompt text and `term.write()` are contract-only assumptions and PENDING | Gate a user-facing opt-in; verify against a live 2FA npm account; wire public CLI/production path (flags all-false in `runNpmExec`) |
| KeePassXC | Injectable read-only adapter plus keyfile-only real local CLI/KDBX read (integration-tested) | Integration-tested (real local CLI/KDBX, keyfile-only read) | Password-bearing DB stdin/prompt path is BLOCKED/out of scope for Task 6; Passkey signing remains PENDING/manual-confirm |
| Passkey / WebAuthn | Origin, RP ID, challenge freshness, credential identity, and cleanup rules are modeled with injected dependencies. Real npm accounts that register a passkey/security key use a Web OTP challenge (`authUrl`/`doneUrl`), NOT a six-digit TOTP; the TOTP provider and OTP injection bridge therefore cannot satisfy that account's publish 2FA | Contract only; real gate PENDING | Integrate a supported browser/authenticator path and pass a real npm WebAuthn challenge |
| WebAuthn headless PoC (Task 8) | Injectable boundary: launcher argv URL parsing with npm-origin allowlist, EOTP `authUrl`/`doneUrl` observation (no polling reimplementation), KeePassXC passkey PEM→base64url in-memory adaptation, and an async-timeout manual-confirm gate orchestrating an injected headless browser; fail-closed on origin/RP ID/freshness/replay/enablement | Contract/unit/security tested with injected fakes; real Playwright/Chromium, real npm WebAuthn challenge and real passkey read all PENDING/BLOCKED | Add Playwright with explicit authorization; observe a real npm `authUrl`; verify real KeePassXC passkey format; wire a public opt-in after the real gate passes |
| npm exec | Exact command catalog and output-redaction policies exist; public route uses a recording runner | Contract only | Wire the opt-in real PTY runner into a user-facing route and connect it to provider automation |
| npm PTY runner | Opt-in `createRealNpmPtyRunner` launches the installed npm CLI in a worker-owned PTY/ConPTY; TTY semantics, argv-array/no-shell, env allowlist, timeout/kill, ANSI strip and redaction are contract/security/unit tested; a real local `npm --version` PTY test passes when explicitly opted in | Real PTY boundary (opt-in, local); Provider automation PENDING | Gate a public CLI opt-in switch; an injected OTP-injection bridge now covers TOTP stdin writing (contract-tested, live ceremony PENDING); Web OTP/Passkey still PENDING |
| Native npm catalog | Three exact read-only shapes are contract-supported; 21 catalog entries are unsupported | Contract only | Verify upstream behavior and add one command shape at a time |
| Package scan and preflight | Local metadata, Git remote comparison, dry-run pack, candidate evidence, and fail-closed checks | Local + contract | Connect live Registry availability and retain evidence provenance |
| Batch planning | Manifest validation, canonical hashing, risk classification, and dry-run reports | Local + contract | Add user-facing approval review and manifest-bound authorization lifecycle |
| Batch execution | Scheduler state machine and SQLite-backed persistence exist; public CLI run creates a local run record only | Contract / programmatic boundary | Wire a real executor into the public CLI and test interruption/reconciliation with a sandbox Registry |
| Publish | Frozen candidate and digest-aware workflow logic exist | Contract only; real gate PENDING | Connect npm publish/Stage APIs through the verified npm CLI and verify Registry read-back |
| Stage | List/inspect/approve/reject workflows enforce summaries and confirmations through recording/trapping boundaries | Contract only; real gate PENDING | Connect actual Stage discovery, download, approval, and rejection; prove placeholder and no-repack behavior first |
| Trusted Publisher | Conservative Trust workflow and stage-only policy are modeled through recording boundaries | Contract only; real gate PENDING | Verify actual npm Trust discovery and stage-only configuration against a disposable package |
| OIDC workflow | Generates a local template from caller-supplied reviewed Action SHAs and runs static policy checks | Local + contract; real gate PENDING | Write the reviewed file, add CI validation, and complete a real GitHub-hosted OIDC Stage publish |
| Token, package, profile, ownership, team, organization management | Command families are declared but unsupported | Unsupported / planned | Verify current npm CLI evidence, define risk and confirmation policy, implement and test individual shapes |
| Distribution | CLI is invoked through the repository npm script; package is marked private and has no public bin/release setup | Not implemented | Decide release model, add build/bin/package validation, and publish only after real gates pass |
| Continuous integration | No GitHub Actions workflow is present in the current repository tree | Not implemented | Add CI for lint, typecheck, tests, license, and public-hygiene checks |
| Cross-platform support | Only Windows 11 x64 with the recorded Node/npm versions is measured | Local evidence on one environment | Add Linux/macOS and supported Windows-version integration coverage |

## Exact npm command catalog

The managed npm execution catalog is version 2. It contains 24 exact argument shapes: three are marked supported for contract execution (`npm --version`, `npm view <package> version`, and `npm whoami`), and 21 are unsupported. “Supported” refers to the injected process-runner contract, not a real npm process or real Registry call.

The full command/effect matrix is maintained in the README and checked against the source catalog by `test/contract/docs-truth.test.ts` and `test/contract/command-coverage.test.ts`. Unsupported shapes must continue to fail closed until each is supported by current upstream evidence and dedicated tests.

## Release-readiness statement

The repository is not yet an end-to-end npm authentication or publishing product. Do not use it against production accounts or packages. Keyfile-only KeePassXC reads are integration-tested against an isolated local CLI/KDBX. The TOTP code provider is contract/unit/security-tested against an injected CLI, and the injected PTY OTP-injection bridge detects an npm-style prompt and types a broker-supplied code into PTY stdin under contract/unit/security tests; a real KeePassXC TOTP read, real npm prompt observation, and a real npm 2FA challenge are not yet evidenced (prompt text and `term.write()` remain contract-only assumptions). Important scope note: npm accounts that have registered a passkey/security key receive a Web OTP (`authUrl`/`doneUrl`) challenge, not a six-digit TOTP — the TOTP provider and OTP injection bridge do not satisfy those accounts' live publish 2FA. The WebAuthn headless PoC (Task 8) adds contract/unit/security-tested parsing, adaptation and orchestration primitives with an injected fake browser and manual gate; no real Playwright/Chromium launch, real npm WebAuthn challenge, or real KeePassXC passkey has been exercised. No real Passkey assertion, password-bearing KeePassXC unlock, real authenticated npm process, real Stage write, real Trust mutation, or real OIDC publish is evidenced by the current test suite.

See [architecture.md](architecture.md) for the as-built boundaries, [roadmap.md](roadmap.md) for the ordered implementation work, and [phase-gates.md](phase-gates.md) for the evidence required to change a PENDING status.
