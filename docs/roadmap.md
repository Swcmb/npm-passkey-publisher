# Implementation roadmap

This roadmap prioritizes the missing production integrations while retaining the repository's seven-phase delivery model. A phase is complete only when its exit evidence exists. Passing unit, contract, fake-adapter, or generated-template tests cannot substitute for a real-service gate.

## Priorities

### P0 — Establish a repeatable delivery baseline

- Add a GitHub Actions CI workflow for lint, typecheck, all test suites, license validation, and public-file hygiene.
- Run the full local gate on the current reference environment and record the actual test counts and versions.
- Decide the supported Node.js/npm version policy and document only measured combinations.
- Add Linux and macOS CI jobs before advertising cross-platform support.
- Keep documentation and the generated CLI help/catalog synchronized.

**Done when:** CI runs on pull requests, all configured jobs pass, and the compatibility matrix has reproducible evidence.

### Phase 1 — Environment Inspector

- Replace the observation-only doctor input with bounded real probes for executable paths, versions, local configuration, and installed components.
- Add explicit network policy: offline checks remain the default; optional Registry identity/availability checks require a user-selected probe.
- Keep `UNSUPPORTED`, `NEEDS_USER_ACTION`, `NOT_CONFIGURED`, `AUTH_EXPIRED`, and `BLOCKED_BY_POLICY` distinct.
- Attach evidence source and timestamp to each probe result.

**Done when:** real Windows environment probes pass, unsupported environments are reported accurately, timeouts fail closed, and no credentials are exposed.

### Phase 2 — Headless WebAuthn proof of concept

- Select and document a real npm test account and isolated Passkey test credential.
- Verify which KeePassXC/browser authenticator path can actually answer the npm RP's challenge. Do not assume `keepassxc-cli` exposes a stable Passkey signing API.
- Add the minimum browser dependency only after a working integration path is proven.
- Validate HTTPS origin, RP ID, challenge freshness/uniqueness, credential identity, signature, user presence/verification, and cleanup.
- Record sanitized evidence; never store private keys or assertions in persistent files.

**Done when:** a real npm WebAuthn challenge completes with the expected credential and origin, and negative-origin/RP/challenge tests fail safely. Until then, Passkey automation remains experimental and disabled.

### Phase 3 — Real npm authentication broker

- Implement the production npm process runner with TTY/PTY/ConPTY preservation.
- Verify the exact npm version's `otplease()`, browser opener, OTP and Web OTP behavior from current upstream source.
- Connect the KeePassXC adapter using an isolated test database and a masked secure prompt.
- Route only recognized challenges; unknown challenges stop without provider fallback.
- Keep the child environment allowlisted and never mutate global npm configuration.

**Done when:** a disposable account can execute representative authenticated npm commands through the real child process, with redacted output and no secret leakage.

### Phase 4 — Command catalog and batch execution

- Add real command execution for one exact npm argument shape at a time.
- Add Registry read adapters for identity, package metadata, Stage metadata, and postcondition verification.
- Connect the public `batch run` command to the scheduler and approved operation executor.
- Persist only non-secret state and evidence references.
- Preserve serialized writes, bounded read concurrency, manifest-hash authorization, and unknown-outcome reconciliation.

**Done when:** a disposable batch can run, survive process interruption, reconcile applied/not-applied/unknown outcomes, and never blindly retry a non-repeatable operation.

### Phase 5 — First publish and Stage

- Verify current npm Stage behavior from official documentation/source, including first-publish placeholder consequences.
- Prove that the staged artifact is byte-identical to the approved candidate (no-repack contract).
- Connect real Stage publish/list/inspect/download/approve/reject operations through the verified npm CLI path.
- Re-read package version, dist-tag, and tarball digest from the Registry after each write.
- Keep direct-first publish opt-in and separately confirmed.

**Done when:** a disposable package completes the full Stage-first lifecycle and every write has an observed Registry postcondition. Any unavailable read-back remains UNKNOWN_OUTCOME.

### Phase 6 — Trusted Publisher and OIDC

- Implement real Trust discovery and stage-only Trust configuration using the current npm CLI behavior.
- Stop on multiple or conflicting existing entries; never revoke/overwrite configuration automatically.
- Write reviewed GitHub Actions templates to a user-selected repository path.
- Require least-privilege permissions and reviewed full Action commit SHAs.
- Complete a real GitHub-hosted OIDC Stage publish and verify the Registry result.

**Done when:** a disposable package/repository/workflow successfully performs a Stage-only OIDC publish with no persistent npm write token.

### Phase 7 — Coverage, distribution, and hardening

- Add support for additional npm command families only after source verification, risk classification, and contract/integration tests.
- Decide and implement a distribution model: package build, executable bin entry, package contents validation, versioning, and release automation.
- Complete Windows, Linux, and macOS compatibility coverage for declared support.
- Add threat-model review, dependency/license review, and release security checks.
- Keep every unverified feature explicitly unsupported or PENDING.

**Done when:** a clean environment can install the released CLI, run its documented commands, and pass the documented integration gates without relying on a developer checkout.

## Delivery rules

- Work in small independently verifiable tasks.
- Run the relevant test before committing each task.
- Commit each coherent task as soon as its tests pass; do not accumulate a whole phase of uncommitted work.
- Push verified commits regularly and record the commit SHA.
- Never enable a production boundary by changing a test fake into a live adapter without separate security review and integration evidence.
- Stop at a failed phase gate; continue only with independent work that cannot misrepresent or bypass the blocked capability.
