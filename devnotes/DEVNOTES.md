# Developer notes — npm-passkey-publisher

> Maintainer-facing repository notes. Keep public-facing behavior claims in README.md and docs/feature-status.md.
> Snapshot: 2026-11-29. Documentation work is isolated on docs/rewrite-project-documentation; source baseline: main at 7c939686b3fdbbdcffd773658d0aafb6f78956e0.

## 1. Project state

The repository is a local-first CLI prototype. The local command registry, pure workflows, security checks, scheduler state model, and injected-boundary tests are present. The end-to-end npm authentication and release path is not operational.

Current critical restrictions:

- Public CLI commands do not perform real remote writes.
- exec -- routes through a recording process runner, not a real npm child process.
- doctor is offline and observation-driven; it does not actively probe installed components.
- auth test is a local challenge-classifier self-check, not a WebAuthn ceremony.
- KeePassXC and WebAuthn remain contract-only.
- Stage, Trust, and publish workflows use recording/trapping boundaries.
- workflow generate returns a template and checks it locally; it does not write a file or invoke GitHub Actions.
- batch run persists a local run record; public CLI scheduler execution remains unconnected.
- No GitHub Actions workflow, package bin entry, build, or release pipeline is present.

See docs/feature-status.md for the full capability matrix and docs/phase-gates.md for real-service exit conditions.

## 2. Reference environment

| Component | Recorded state |
|---|---|
| OS | Windows 11 (win32 10.0.26100, x64) |
| Node.js | v24.22.2 |
| npm | 11.19.1 |
| KeePassXC CLI | Not found on reference PATH; real adapter unverified |
| Browser | No real WebAuthn run recorded |
| Playwright | Not installed |
| Linux / macOS | Not tested |

Only the Windows/Node/npm combination above is a measured baseline. Candidate versions such as npm 12.x or Playwright 1.61+ are not supported until measured.

## 3. Architecture map

- CLI entry: src/cli.ts.
- Command registry and route dispatch: src/commands.ts.
- Configuration validation: src/config.ts.
- Offline doctor aggregation: src/doctor.ts, src/doctor-edge.ts.
- Provider inventory and challenge classifier: src/auth.ts, src/challenge-router.ts.
- Injectable KeePassXC inspection: src/keepass-adapter.ts.
- Injected WebAuthn ceremony model: src/webauthn-bridge.ts.
- npm command catalog and recording execution boundary: src/npm-exec.ts, src/exec-edge.ts.
- Local package scanning and preflight: src/scan.ts, src/preflight.ts.
- Manifest and capability model: src/manifest.ts, src/capability.ts.
- Scheduler persistence and reconciliation model: src/scheduler.ts, src/scheduler-state.ts, src/scheduler-store.ts.
- Stage, Trust, and OIDC workflows: src/stage-workflow.ts, src/trust-workflow.ts, src/oidc-workflow.ts.
- Status and verification: src/status-workflow.ts, src/status-edge.ts.
- Security helpers: src/redact.ts, src/evidence-gate.ts.

The architecture intentionally separates pure policy/workflow logic from external effects. Production work should add reviewed boundary adapters without weakening pure workflow checks.

## 4. Package scripts

Install the locked development dependencies with npm ci.

- npm run cli -- <args>: invoke the CLI from the checkout.
- npm run lint: ESLint.
- npm run typecheck: TypeScript check.
- npm run test:unit: unit suite.
- npm run test:contract: contract suite.
- npm run test:integration: integration suite.
- npm run test:security: security suite.
- npm run test:webauthn:contract: WebAuthn contract suite.
- npm run test:phase-gates: phase-gate suite.
- npm run test:e2e: CLI workflow suite.
- npm run check:license: source/license check.
- npm run check:public-hygiene: tracked-file public hygiene check.
- npm run benchmark:doctor: offline doctor benchmark.

The package has only development dependencies, is marked private, and does not expose a public executable entry point. There are no .github/workflows files at the inspected source baseline.

## 5. Environment variables

NPM_PASSKEY_STATE_FILE selects the local state file used by status/verification paths. Other request-specific CLI edge inputs are documented alongside the corresponding source modules and tests; do not add secret values to this file.

Do not commit KDBX master passwords, npm tokens, OTP values, Passkey private keys, assertions, cookies, OIDC tokens, local .env files, or machine-specific paths.

## 6. Decisions and rationale

| Decision | Rationale | Revisit when |
|---|---|---|
| Keep the main runtime dependency-free | The current prototype can run its pure workflows and tests with Node built-ins and dev dependencies | A real adapter proves that a runtime dependency is necessary |
| Keep npm ci and package-lock.json | The repository scripts and exact tested npm baseline use npm | The maintainer approves a package-manager change |
| Keep external boundaries injected/recording until evidence exists | Prevents contract tests from creating unintended Registry or account mutations | A real adapter passes security and integration gates |
| Keep unknown challenges fail-closed | Provider fallback could route secrets or approvals to the wrong mechanism | Only a reviewed protocol-specific design can change this |
| Keep Stage-first as the publish default | Candidate and Registry postconditions should be proven before public release | Current npm Stage semantics and the real lifecycle are validated |
| Keep Trust permission stage-only | Limits the OIDC workflow's publish authority | A separate user-authorized policy decision explicitly changes scope |
| Treat doctor 5-second target as unaccepted | Existing benchmark measures an offline snapshot, not actual environment probes | Maintainer records acceptance or a revised measured target |

## 7. Known gaps and next work

1. Add pull-request CI for lint, typecheck, test suites, license, and public-file hygiene.
2. Implement real environment probes with explicit offline/online modes.
3. Verify KeePassXC CLI and isolated KDBX behavior.
4. Complete the real npm WebAuthn proof of concept before enabling automated Passkey.
5. Add a real npm child-process runner with TTY/PTY/ConPTY semantics.
6. Connect read-only Registry queries and postcondition verification.
7. Connect public CLI batch execution to the durable scheduler and reconcile interrupted operations.
8. Complete Stage-first lifecycle proof and real Registry read-back.
9. Complete real Trusted Publisher discovery/configuration and OIDC Stage publish.
10. Decide package distribution, bin entry, build, release, and platform support.

Do not combine these into a single large integration change. Each adapter and user-visible command should be delivered as a small, tested unit.

## 8. Development and Git discipline

- Read the current command registry and relevant tests before changing a workflow.
- Preserve the single source of truth for command status in src/commands.ts and npm execution status in src/npm-exec.ts.
- Update README command tables only when source command status changes; docs-truth.test.ts checks the CLI table and catalog counts.
- Update docs/public-file-allowlist.txt whenever tracked files change.
- Run the relevant test after each task, then commit the smallest coherent verified change.
- Push verified commits regularly. The public main branch is already present remotely; do not retain the old note that the initial project push is pending.
- Do not force-push or rewrite public history without explicit authorization.

## 9. Local evidence and unresolved gates

The previously recorded doctor benchmark is an offline/local benchmark only. Its 5-second target has not been accepted.

No current evidence in this repository proves:

- Real KeePassXC database unlock or Passkey access.
- A real npm WebAuthn assertion.
- A real npm child-process session through this CLI.
- A real npm Stage publish or approval.
- A real Trusted Publisher mutation.
- A real GitHub-hosted OIDC publish.
- Cross-platform runtime support.
- A distributable npm package or automated release.

Keep every item PENDING until a separately authorized test produces sanitized, reproducible evidence.
