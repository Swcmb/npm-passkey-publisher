# Phase gates — npm-passkey-publisher

> Review snapshot: 2026-11-29. Repository: [Swcmb/npm-passkey-publisher](https://github.com/Swcmb/npm-passkey-publisher), public default branch: `main`.
>
> This document describes implementation evidence in the repository, not the intended product interface. A local or contract gate cannot satisfy a real-service gate.

## Evidence vocabulary

| Label | Meaning |
| --- | --- |
| `local` | The behavior was run in the recorded local reference environment. |
| `contract` | The behavior was verified with injected boundaries, fakes, or deterministic fixtures. |
| `real` | The behavior was observed against the real external service or product. |
| `PENDING` | Required evidence has not been collected. It is not a pass. |
| `BLOCKED` | A prerequisite is absent; dependent capability must remain disabled. |

The reference environment recorded in README is Windows 11 x64, Node.js v24.22.2, and npm 11.19.1. A real local KeePassXC CLI keyfile-only read against an isolated KDBX is integration-tested; the password-bearing unlock path remains BLOCKED/out of scope. Browser WebAuthn, Playwright, live npm authentication, Registry writes, and OIDC execution remain unverified/PENDING.

## Overall status

| Phase | Scope | Local / contract status | Real-service status |
| --- | --- | --- | --- |
| 1 | Environment Inspector | Implemented and contract-tested; opt-in bounded local version probes are Integration-tested on the reference Windows host (`P1-doctor-probe-local` PASS) | PENDING: real npm identity/challenge evidence and compatibility evidence |
| 2 | Headless WebAuthn PoC | Validation bridge contracts exist; automation disabled | BLOCKED / PENDING: real npm WebAuthn ceremony |
| 3 | npm Auth Broker | Provider inventory, fail-closed routing, injected adapter contracts | PENDING: real KeePassXC, npm process and interactive challenge |
| 4 | Command Catalog + Batch Engine | Catalog, manifest planner, durable local scheduler state, reconciliation contracts | PENDING: actual operation executor and Registry reconciliation |
| 5 | First Publish + Stage | Preflight and frozen-candidate workflows with trapping boundaries | PENDING: placeholder/no-repack evidence and real Stage write/read-back |
| 6 | OIDC Trust Manager | Trust workflow contracts and static OIDC template validation | PENDING: real npm Trust configuration and GitHub-hosted OIDC Stage run |
| 7 | Coverage + Hardening | CLI command registry, help, status/verify and documentation truth tests | PENDING: end-to-end service coverage, automated CI and installable release |

## Phase 1 — Environment Inspector

**Status: local/contract implementation present; external integration evidence pending.**

Implemented:

- Configuration parsing and validation.
- Local environment snapshot model.
- Compatibility evidence schema that requires an evidence source and test record before a component can be labeled verified.
- Doctor benchmark script.

Not yet proven:

- Live discovery of KeePassXC CLI and browser installations.
- Live KDBX database unlock and credential metadata access.
- npm Registry authentication or remote identity.
- Cross-platform behavior.

The recorded doctor performance figures are measurements from an offline local run. The 5-second target remains an assumption until the maintainer accepts or revises it in a recorded decision. Benchmark speed does not establish external compatibility.

**Exit evidence:** local config and doctor tests; a measured reference-environment record; a maintainer decision for any performance threshold.

**Downstream rule:** missing or unverified external components remain NOT_CONFIGURED, UNSUPPORTED, or PENDING; they must not be reported as ready.

## Phase 2 — Headless WebAuthn PoC

**Status: contract-only; automated Passkey use is disabled. Real gate is PENDING.**

Implemented:

- WebAuthn request and credential metadata validation.
- RP ID, Origin, challenge and credential identity checks in deterministic contracts.
- A fail-closed bridge contract with a PENDING real-gate result.

Missing:

- Playwright runtime dependency and actual browser launcher.
- Browser Virtual Authenticator or an equivalent supported signing adapter.
- Real npm challenge acquisition and completion.
- Verification against a disposable npm test account and an isolated KeePassXC database.
- Evidence of browser-context and temporary-state cleanup.

**Required real exit evidence:**

1. A user-authorized disposable npm test account and package.
2. An isolated KeePassXC test database and entry.
3. A real headless browser challenge completed through the npm-supported flow.
4. Observed Origin, RP ID, challenge freshness and credential identity.
5. A negative test for wrong Origin and wrong RP ID.
6. Proof that private key material is not written to disk, argv, environment variables or logs.
7. Cleanup evidence.

A mock assertion or contract test cannot pass this gate.

**Failure behavior:** automated Passkey support remains disabled. Passkey-dependent implementation stops pending a revised technical proposal. Independent local planning and documentation work may continue.

## Phase 3 — npm Auth Broker

**Status: architecture and contracts present; native authentication path is PENDING.**

Implemented:

- Static provider inventory for Passkey, TOTP, Session, Password, Manual and OIDC.
- Local challenge-classifier and routing self-test.
- Fail-closed behavior for unknown and unsupported challenge types.
- Injectable KeePassXC adapter contract.
- Versioned npm command catalog and recording process-runner boundary.

Missing:

- Password-bearing KDBX unlock through a secure stdin/prompt path (keyfile-only local CLI/KDBX read is integration-tested; the password path is BLOCKED/out of scope for Task 6).
- Real credential retrieval through an explicit supported integration path.
- Native npm process creation with TTY/PTY or ConPTY preservation.
- npm browser launcher integration and actual interactive challenge handling.
- Verified provider execution and session lifecycle management.

**Required exit evidence:** a real local KeePassXC test and a real npm authentication flow using the measured npm version. Record provider-specific evidence independently; one provider passing does not validate the others.

**Failure behavior:** disable the failing provider path. Do not silently fall back to another provider or present a local self-test as authentication success.

## Phase 4 — Command Catalog + Batch Engine

**Status: planner and durable local state are implemented; real operation execution is PENDING.**

Implemented:

- Explicit npm command catalog with supported and unsupported argument shapes.
- Manifest validation, canonical hash and risk classification.
- Approval capability bound to manifest hash, operation set, candidate digest and expiry.
- Durable scheduler state and local run records.
- Resume/reconciliation logic that refuses blind retry when the Registry result is unknown.
- Cancellation that marks queued work skipped without claiming remote rollback.

Current boundary:

- batch run on the public CLI creates a local run record.
- Actual scheduler operation execution remains unavailable from the public CLI.
- Registry reconciliation depends on an injected boundary; no live Registry read-back is connected.
- The managed npm execution catalog has three supported contract-tested shapes; it has not run a real npm process through the public CLI.

**Required exit evidence:** an isolated test executor, a real read-only npm operation, a restart/reconciliation test, and one separately authorized idempotent or safely repeatable operation. Destructive operations require their own approval path.

**Failure behavior:** unresolved operations stay unresolved; the scheduler must not replay non-repeatable work automatically.

## Phase 5 — First Publish + Stage

**Status: pure workflow logic and safety gates are contract-tested; Registry writes are trapped.**

Implemented:

- Local package preflight model.
- Frozen candidate and digest-binding workflow.
- Stage-first and direct-first policy logic.
- Approval summary and destructive-action confirmation model.
- Explicit UNKNOWN_OUTCOME and POSTCONDITION_MISMATCH handling.
- Recording/trapping public CLI boundaries.

Missing:

- A native npm pack/publish/Stage execution adapter.
- Official-source evidence for first-Stage placeholder consequences for the selected npm version.
- Proof of no-repack / byte identity for the real npm workflow.
- Real Registry read-back and tarball digest comparison.
- A disposable package lifecycle test from preflight through final verification.

**Required real exit evidence:** first establish current official behavior and no-repack semantics; then execute a separately authorized Stage publish to a disposable package, read the result back from the Registry, and compare the observed artifact digest.

**Failure behavior:** no publish when prerequisite evidence is missing. On unavailable read-back or digest mismatch, stop and reconcile manually; never retry, roll back, or republish automatically.

Direct-first publishing remains a separate opt-in gate and is not required for the Stage-first MVP.

## Phase 6 — OIDC Trust Manager

**Status: workflow and Trust policies are contract-tested; real Trust mutation and OIDC execution are PENDING.**

Implemented:

- Conservative Trust conflict handling.
- Stage-only workflow policy; --allow-publish is not generated by default.
- Destructive Trust action confirmation model.
- GitHub Actions YAML string generation.
- Static least-privilege permission checks.

Missing:

- Native npm Trust discovery and mutation.
- A workflow generator that writes to a user-selected repository path.
- Validation of the written workflow in the target repository.
- Real GitHub-hosted runner OIDC identity exchange.
- Real Stage publish and Registry postcondition verification.
- A tested operational policy for Trust configuration limits and deadlines.

**Required real exit evidence:** a disposable npm package, a matching GitHub repository/workflow, explicit Trust setup, a GitHub-hosted Stage-only run, and Registry read-back proving the expected Stage exists.

**Failure behavior:** do not claim OIDC support from YAML generation or static checks. Do not create persistent npm write tokens as a fallback.

## Phase 7 — Coverage + Hardening

**Status: local CLI surface and contract coverage are present; production readiness is not met.**

Implemented:

- Command registry and generated help.
- Local setup, config validation, doctor, status, scan and manifest planning.
- Recording workflows for publish, Stage, Trust and workflow generation.
- A versioned native npm argument catalog.
- Contract, unit, integration, security, WebAuthn-contract and end-to-end test suites.
- README/help synchronization test.
- Public tracked-file allowlist test and public-hygiene checks.

Current catalog truth:

- 46 visible CLI command shapes are documented in README and compared with generated help.
- The visible command registry includes available, planned and unsupported shapes; availability describes only the declared local/recording boundary.
- The managed npm execution catalog declares 23 entries with 24 exact shapes: three entries are supported for contract execution and 20 are unsupported (the trust apply entry declares two concrete shapes).
- Hidden aliases are intentionally omitted from canonical help.
- No public command currently performs a real authenticated npm Registry write.

Additional missing release gates:

- Extend the existing Linux/Windows CI workflow with real-service gates; the current workflow runs only the local gate.
- Add a package bin entry and define whether/when the package becomes publishable; package.json currently has private: true.
- Add an installation/upgrade/release test.
- Run real integration coverage on supported OS and tool versions.
- Complete a whole-repository independent review after the current command-coverage work.

**Failure behavior:** keep unsupported shapes explicitly unsupported. Do not release or advertise a capability that depends on a pending real-service gate.

## Cross-cutting release gates

| Gate | Current state | Required evidence |
| --- | --- | --- |
| Public repository | Verified public; default branch is main | GitHub repository metadata |
| Documentation truth | README command matrix is contract-checked against generated help | npm run test:contract |
| Public file boundary | Allowlist enumerates tracked files and has a self-check | npm run test:unit |
| License | GPL-3.0-or-later and source-header check exist | npm run check:license |
| Public hygiene | Forbidden paths/patterns checked against tracked files | npm run check:public-hygiene |
| CI | Not configured in the current tree | Add and pass GitHub Actions PR workflows |
| Installable CLI | Not configured (private: true, no bin) | Packaging and installation tests |
| Real npm/Passkey/KeePassXC | PENDING | User-authorized disposable integration tests |
| Real Registry Stage/Trust | PENDING | Read/write plus postcondition evidence |
| OIDC | PENDING | GitHub-hosted Stage-only OIDC run |

## Verification commands

Run from the repository root:

    npm ci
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

A phase is complete only when its stated exit evidence exists. Passing this local test list proves local/contract behavior only; it cannot promote any real-service gate from PENDING to PASS.
