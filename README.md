# npm-passkey-publisher

**A CLI-first npm authentication broker and release orchestration toolkit.**

npm-passkey-publisher is an experimental local-first project for safer npm authentication, package preflight, batch release planning, Stage-first publishing, and Trusted Publisher/OIDC workflows. It is designed around the existing npm CLI and a local KeePassXC credential store.

> **Project status: experimental safety scaffold.** The repository currently provides a tested CLI contract, local planners, recording workflows, and fail-closed security boundaries. It is not yet a production npm authentication or publishing tool.
>
> **Two distinct write surfaces — do not conflate them:**
> - The **default public command path** runs on recording/trapping boundaries and performs **no real authenticated Registry write**. `stage approve`, `stage reject`, `exec`, and the `publish` family stop at a trap or user-action gate and write nothing.
> - The **opt-in real path** is `auth challenge -- <npm args...>` (and, for reads only, `NPM_PASSKEY_REAL_STAGE=1`). It runs the real npm CLI under a real PTY, dispatches npm's real Web OTP `authUrl` to a system-installed Edge/Chrome, and lets the user complete the confirmation with a real KeePassXC passkey. Anything that actually reaches the Registry goes through **that** manual-passkey gate — it is **not** an unattended/fail-open write, and this tool never fabricates an assertion or captures a token.

## Current status at a glance

| Area | Current implementation | Evidence boundary |
| --- | --- | --- |
| CLI and configuration | Command registry, help, config validation, local setup | Local execution + contract tests |
| Environment inspection | Local snapshot plus opt-in bounded local process probes and compatibility evidence model | Local/integration; probes off by default, no network or credential access |
| Package scan | Local package preflight and sanitized inventory | Local/contract |
| Authentication | Provider inventory, challenge-routing self-test, and five-module passkey architecture (`NpmChallengeObserver` / `BrowserAuthAdapter` / `KeePassXCPasskeyProvider` / `WindowsUIAutomationAdapter` / `AuthenticationBroker`). npm is phasing out TOTP; passkey-only accounts use Web OTP, so the TOTP provider is not valid live 2FA for them | Contract-tested; a real npm Web OTP challenge + real KeePassXC passkey were verified end to end on 2026-11-30, but through the npm CLI and this tool's PTY boundary — the broker's own CLI route stays fail-closed |
| KeePassXC | Injectable read-only adapter plus real local CLI/KDBX keyfile-only read; `KeePassXCPasskeyProvider` models a real KDBX passkey with **no programmatic signing API** | Integration-tested (real local CLI/KDBX, keyfile-only read); real passkey held in a keyfile-only KDBX and used successfully, but signing is always a human confirmation in the desktop app |
| WebAuthn | Validation bridge, security contracts, and real system Chrome/Edge factory (bundled Chromium rejected) | Contract + integration-tested with a faked RP page; **REAL_SERVICE_VERIFIED (2026-11-30)** for the npm side — real `authUrl` observed, Edge dispatch, real passkey approval, Registry read-back matched. RP ID contract corrected to `www.npmjs.com` |
| npm execution | Versioned command catalog; recording boundary by default, `NPM_PASSKEY_REAL_EXEC=1` opts into a real local npm process for cataloged read-only shapes | Contract + opt-in local real-process integration; no Registry authentication |
| Batch | Manifest planning, durable local records, reconciliation reports; opt-in `NPM_PASSKEY_BATCH_EXEC=1` bounded executor for cataloged read-only shapes; opt-in `NPM_PASSKEY_BATCH_RECONCILE=1` real **read-only** Registry read-back for `resume`; opt-in `NPM_PASSKEY_BATCH_WRITE=1` structural write-path router seam (see below) | Local/contract + opt-in real read-only Registry read-back (version/dist-tag/integrity); read-only executor only — writes stay a manual gate, no Registry write/reconciliation of writes. The write router needs a second gate (`NPM_PASSKEY_REAL_CHALLENGE=1`) **and** exact argv from `NPM_PASSKEY_WRITE_APPROVAL`; absent that document every write is `blockedByPolicy`, catalog write shapes stay `unsupported`, so the public CLI still executes zero real writes and automates zero passkey prompts |
| Publish and Stage | Frozen-candidate workflow and approval gates | Recording/trapping boundaries inside this tool; the underlying npm Stage→approve→read-back path is **REAL_SERVICE_VERIFIED (2026-11-30)** on a real public package (see `devnotes/PHASE-C-REAL-VERIFICATION.md`) |
| Trusted Publisher | Conservative Trust workflow and stage-only policy | Recording/trapping boundaries; zero Trust mutations |
| GitHub OIDC | Least-privilege workflow YAML generator | Static/local; bounded opt-in file write; no OIDC run |
| Distribution | `bin` + `files` + `build`/`prepack` wiring and a build tsconfig | `npm pack`/local/global install verified; published publicly as `npm-passkey-publisher@0.1.0` on 2026-12-02 after explicit user authorization, with Registry read-back and byte-identical tarball integrity |

The distinction between **available**, **contract-tested**, and **real-service verified** is intentional. A command marked available means its documented local or recording boundary is wired; it does not mean its external service integration is production-ready.

## Design goals

- Keep npm CLI responsible for npm Registry protocol and package operations.
- Use KeePassXC as the local credential source; do not invent a private-key export API.
- Route authentication challenges explicitly and fail closed on unknown or unsupported challenges.
- Make package candidates immutable before a release decision; bind approval to the exact artifact digest.
- Prefer Stage-first publishing and Stage-only OIDC permissions.
- Make batch operations auditable, resumable, and conservative around unknown outcomes.
- Keep secret values out of arguments, environment variables, logs, manifests, and persisted state.
- Never bypass npm 2FA, weaken account security, or silently retry an unknown write outcome.

## Quick start

### Requirements

The only measured reference environment currently recorded by the project is:

- Windows 11 x64
- Node.js 24.22.2
- npm 11.19.1

Other operating systems and versions remain unverified. The following were verified in the reference environment: a real KeePassXC CLI keyfile-only read against an isolated local KDBX; a real system-Edge WebAuthn assertion via Playwright Credentials (the relying-party page is faked offline); and a live npm flow through `auth challenge --` (real Web OTP `authUrl`, real KeePassXC passkey confirmation, real Stage publish/approve with Registry read-back, real Trusted Publisher creation, and a GitHub-hosted OIDC stage publish). Still unverified: the password-bearing KDBX unlock path, and any unattended (non-human-confirmation) passkey automation.

### Install development dependencies

    git clone https://github.com/Swcmb/npm-passkey-publisher.git
    cd npm-passkey-publisher
    npm ci

### Run the local CLI

    npm run cli -- --help
    npm run cli -- doctor
    npm run cli -- config validate
    npm run cli -- status
    npm run cli -- auth list
    npm run cli -- auth test

The repository defines an npm package `bin` entry `npm-passkey-publisher` that points at the built `dist/cli.js`. `package.json` is `private: false` since the authorized 2026-12-02 release of `0.1.0`, so the package is installable from the public registry as well as from a packed tarball:

    npm run build            # tsc -p tsconfig.build.json  -> dist/
    npm pack                 # prepack runs the build, then packs dist/ + README + LICENSE
    npm install -g ./npm-passkey-publisher-0.0.0.tgz
    npm-passkey-publisher --help

From a checkout you can still run `npm run cli -- ...`. Build output (`dist/`) is git-ignored and excluded from the public-file allowlist.

The `doctor` command is offline by default and spawns no process. Add `"probeMode": "local"` to the validated config to opt into bounded version probes of node, npm, KeePassXC CLI, chrome, and git. The no-argument `status` overview also uses `createDoctorInputs(config)`, so opt-in `probeMode: 'local'` affects `status` as well as `doctor`. Each probe uses `execFileSync` with a 5-second timeout and no `shell` option (on Windows the npm probe invokes the fixed `cmd.exe /c npm --version` form); it records `source=<command>; observedAt=<ISO>` evidence, never reads credentials, and never calls the network. A failed probe (for example `chrome --version` on Windows) is reported as `NOT_CONFIGURED` with `probeFailed: true`. These checks are local-process evidence only, not real-service verification.

### Run checks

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

By default the public CLI does not authenticate to npm or perform a Registry write; the only route that reaches the Registry is the opt-in `auth challenge --` manual-passkey gate described above. The scan workflow is local preflight over an injected boundary.

## Compatibility matrix

Only measured environments are described as tested. Candidates are not compatibility promises.

| Component | Tested value | Evidence / limitation |
| --- | --- | --- |
| OS | Windows 11, win32 10.0.26100, x64 | Reference environment |
| Node.js | v24.22.2 | Measured locally |
| npm | v11.19.1 | Measured locally |
| KeePassXC CLI | 2.8.0 (measured) | Integration-tested: real keyfile-only read against an isolated local KDBX; password-bearing path not verified |
| KeePassXC Browser Integration | Untested | No browser extension handshake verified |
| Chromium | System-installed Edge 158 used | A real `navigator.credentials.get()` ECDSA P-256 assertion was produced and crypto-verified in system Edge via Playwright Credentials; the RP page is faked offline. No bundled Chromium is used, and no *automated* npm-origin ceremony is claimed |
| Playwright | ^1.65.1 (built-in dependency, dynamically imported, opt-in) | Used only against system-installed Chrome/Edge; no bundled Chromium. A real Edge WebAuthn assertion is integration-tested |
| npm Registry | Real writes exercised only through the manual `auth challenge --` gate | **REAL_SERVICE_VERIFIED (2026-11-30)**: a `stage publish` wrote a real `0.0.0-stage` placeholder, and a passkey-approved `stage approve` published `0.1.1` with byte-identical tarball integrity/shasum read back from the Registry. The default public command path still performs no authenticated write |
| GitHub OIDC | Generated template ran end to end on a real GitHub-hosted runner through native npm OIDC | **REAL_SERVICE_VERIFIED (2026-11-30)**: run `46377122358` completed with all 7 steps `success` and no `NPM_TOKEN`; provenance was signed and published to the sigstore transparency log, and `npm-passkey-publisher-test@0.1.1` was staged (id `81aff3ba-…`), then read back by this tool. Two platform constraints remain: provenance requires a **public** source repository, and `stage publish` only stages — the real version still needs `npm stage approve` (passkey) to become visible |

Compatibility becomes supported only after a reproducible environment check and evidence record are added.

## CLI command status

The command registry in src/commands.ts is the source of truth. The table below is mirrored by test/contract/docs-truth.test.ts.

Status meanings:

- **available** — command is wired and locally/contract verified at its documented boundary.
- **planned** — placeholder command family; currently no side effects.
- **unsupported** — exact shape is intentionally rejected; it exits with code 4 and performs no operation.

Exit codes: 0 success, 1 operational failure, 2 usage/configuration error, 3 policy block, 4 user action or unresolved capability.

### CLI commands (npm-passkey <command>)

Default command routes below are local/recording-only and perform no real remote write. The **only** path that reaches the Registry is the opt-in `auth challenge -- <npm args...>` manual-passkey gate (plus read-only `NPM_PASSKEY_REAL_STAGE=1` for `stage list/inspect/download`). Planned and unsupported shapes have no side effects.

| Command | Status | Effects |
| --- | --- | --- |
| `setup` | available | Validates and writes non-secret local JSON configuration |
| `config validate` | available | Pure read-only config validation |
| `doctor` | available | Read-only local environment snapshot; opt-in bounded local version probes via `NPM_PASSKEY_DOCTOR_PROBE_MODE=local` or config `probeMode: "local"`, zero Registry calls |
| `status` | available | Read-only local overview of configuration, account references, batch runs and Trust records |
| `status <runId>` | available | Read-only status aggregation over persisted local state |
| `auth test` | available | Local challenge-classifier and routing self-test; no browser or authentication ceremony |
| `auth list` | available | Static provider-type inventory; no credential values |
| `auth passkey` | available | Runs the five-module passkey broker with fail-closed defaults; no real npm challenge, browser launch, KeePassXC access or token fabrication; real npm 2FA stays a manual gate. A real npm Web OTP challenge + real KeePassXC passkey were verified on 2026-11-30 through the npm CLI, not through this route |
| `auth challenge -- <npm args...>` | available | Opt-in real npm 2FA ceremony for this tool's own CLI. Set `NPM_PASSKEY_REAL_CHALLENGE=1`, `NPM_PASSKEY_CHALLENGE_BROWSER=edge\|chrome`, optional `NPM_PASSKEY_CHALLENGE_TIMEOUT_MS`. Runs the given npm command under a real PTY (with `--browser=false` so npm does not block on its own ENTER prompt), extracts the `authUrl`, opens it in a system-installed Edge/Chrome, and lets npm poll its own `doneUrl`. Default (gate off) starts nothing and reports `NOT_ATTEMPTED`. Reports `NO_CHALLENGE_REQUIRED` when npm exits 0 without needing 2FA; a masked `***` authUrl is `FAILED`. Never fabricates an assertion or captures a token. **REAL_SERVICE_VERIFIED (2026-11-30)**: `stage reject` through this route reached `COMPLETED` with a real Edge + KeePassXC passkey; run it from the built binary (`node dist/cli.js`), not `tsx` |
| `exec -- <npm args>` | available | Catalog-only npm-exec boundary; recording stand-in by default. `NPM_PASSKEY_REAL_EXEC=1` opts into a real local npm process for supported read-only shapes; still no Registry authentication or write |
| `scan <dir>` | available | Local package preflight; optional sanitized inventory output |
| `batch plan <manifest>` | available | Read-only manifest validation, canonical hash and dry-run report |
| `batch run` | available | Creates a durable local run record (PENDING) by default. `NPM_PASSKEY_BATCH_EXEC=1` opts into a bounded executor that runs only cataloged read-only shapes (recording runner; `NPM_PASSKEY_REAL_EXEC=1` selects a real local PTY runner); writes stay a manual gate with no Registry authentication. `NPM_PASSKEY_BATCH_WRITE=1` additionally wires a structural write-path router (`src/write-path-router.ts`): writes are blocked unless `NPM_PASSKEY_REAL_CHALLENGE=1` **and** a valid `NPM_PASSKEY_WRITE_APPROVAL` document supplies the exact argv (`src/write-argv-approval.ts`). Catalog write shapes stay `unsupported`, so no write executes and no passkey prompt is automated; a hermetic full-chain test pins the gates |
| `resume <id>` | available | Read-only reconciliation report; no blind retry. `NPM_PASSKEY_BATCH_RECONCILE=1` opts into a real **read-only** Registry read-back (`npm view` version/dist-tag/integrity) so an `UNKNOWN_OUTCOME` resolves to not-applied / applied-verified / applied-digest-mismatch; without it every read-back is reported `registry-unavailable`. Never writes |
| `cancel <id>` | available | Marks queued operations SKIPPED; no remote rollback |
| `verify --batch <id>` | available | Read-only local/postcondition verification; real gate remains pending without observed evidence |
| `publish bootstrap` | available | In-memory Stage-first workflow; stops at user-action gate; zero writes |
| `publish direct` | available | In-memory direct-first workflow; stops at user-action gate; zero writes |
| `publish stage` | available | In-memory Stage-first workflow; stops at user-action gate; zero writes |
| `stage list` | available | Read-only boundary; recording stand-in by default, opt-in real `npm stage list --json` via `NPM_PASSKEY_REAL_STAGE=1`; never a write |
| `stage inspect` | available | Read-only per-ID boundary; recording stand-in by default, opt-in real `npm stage view --json` via `NPM_PASSKEY_REAL_STAGE=1`; never a write |
| `stage download` | available | Read-only per-ID tarball-metadata boundary; recording stand-in by default, opt-in real `npm stage download <id> --json` via `NPM_PASSKEY_REAL_STAGE=1`; parses only the JSON metadata (filename/size/integrity/shasum/entryCount), never a write |
| `stage approve` | available | Digest-bound approval summary followed by a trapping write boundary |
| `stage reject` | available | Per-ID destructive confirmation followed by a trapping write boundary |
| `trust apply <package>` | available | Stage-only Trust workflow through a recording boundary; no mutation |
| `trust list` | available | Recording-only Trust inventory; no Registry query |
| `trust verify <package>` | available | CLI-only alias rendering a recording-only Trust list read; no Registry query |
| `trust revoke <package>` | available | Read-only findings; never mutates Trust |
| `workflow generate` | available | Generates a reviewed, least-privilege OIDC YAML string; does not write a file or publish |
| `token` | planned | No side effects |
| `package` | planned | No side effects |
| `profile` | planned | No side effects |
| `token list` | unsupported | No upstream evidence in the current managed catalog |
| `token create` | unsupported | Long-lived npm write-token creation is outside the current policy |
| `token revoke` | unsupported | Declared for coverage only; no operation |
| `package access` | unsupported | No operation |
| `package owner` | unsupported | No operation |
| `package deprecate` | unsupported | No operation |
| `package dist-tag` | unsupported | No operation |
| `package unpublish` | unsupported | Destructive shape; no operation |
| `profile get` | unsupported | No operation |
| `profile set` | unsupported | No operation |
| `2fa enable` | unsupported | No operation |
| `owner ls` | unsupported | No operation |
| `team create` | unsupported | No operation |
| `org members ls` | unsupported | No operation |
| `view dist-tags` | unsupported | No operation |

Hidden compatibility aliases (verify <runId>, bare inspect/approve/reject/list/revoke) route to canonical commands but are intentionally omitted from generated help and this matrix.

### Managed npm execution catalog (exec --, catalog v2)

supported means the exact argument shape is allowlisted and contract-tested against an injected runner. It does **not** mean that the public CLI has launched the real npm process or completed a live Registry request. There are currently three supported entries and 20 explicitly unsupported catalog entries (the trust apply entry declares two concrete shapes).

| npm command | Family | Status | Auth | Risk class |
|---|---|---|---|---|
| `npm --version` | metadata | supported (contract-tested) | none | read-only |
| `npm view <package> version` | registry-reads | supported (contract-tested) | none | read-only |
| `npm whoami` | identity | supported (contract-tested) | native-session | read-only |
| `npm profile set <field> <value>` | profile | unsupported | native-session | state-changing |
| `npm 2fa enable` | two-factor | unsupported | native-session | state-changing |
| `npm publish` | package | unsupported | native-session | destructive |
| `npm unpublish <package>` | package | unsupported | native-session | destructive |
| `npm deprecate <package>@<version> <message>` | package | unsupported | native-session | state-changing |
| `npm dist-tag add <package>@<version> <tag>` | package | unsupported | native-session | state-changing |
| `npm access set public <package>` | package | unsupported | native-session | state-changing |
| `npm stage list` | stage | unsupported | native-session | read-only |
| `npm stage view <stage-id>` | stage | unsupported | native-session | read-only |
| `npm stage approve <stage-id>` | stage | unsupported | user | state-changing |
| `npm stage reject <stage-id>` | stage | unsupported | user | destructive |
| `npm stage download <stage-id>` | stage | unsupported | native-session | read-only |
| `npm trust github --file <f> --repository <r> --allow-stage-publish`<br>`npm trust github <package> --file <f> --repository <r> --allow-stage-publish` | trust | unsupported | native-oidc | state-changing |
| `npm trust list` | trust | unsupported | native-session | read-only |
| `npm trust revoke <package> --id <trust-id>` | trust | unsupported | user | destructive |
| `npm token list` | tokens | unsupported | native-session | read-only |
| `npm owner ls <package>` | owners | unsupported | native-session | read-only |
| `npm team create <team>` | teams | unsupported | native-session | state-changing |
| `npm org members ls <org>` | organizations | unsupported | native-session | read-only |
| `npm view <package> dist-tags` | registry-reads | unsupported | none | read-only |

The catalog includes source references to the npm 11 CLI documentation. Unsupported shapes are rejected by the managed boundary. The lower-level manual-only execution mode is not exposed by the public CLI.

## Architecture

The implementation is deliberately split into pure workflow logic and injectable external boundaries:

    CLI entry
      src/cli.ts
          |
          v
    Command registry and help
      src/commands.ts
          |
          v
    Command-specific edge facades
      *-edge.ts
          |
          +--> pure workflows / validation / state machines
          |
          +--> recording or trapping boundaries (current public default)

Key modules:

- config.ts — configuration validation and effective paths.
- doctor.ts — local environment snapshot and evidence registry; doctor-probes.ts — opt-in bounded local version probes (isolated from the CLI path).
- auth.ts / challenge-router.ts — provider inventory and fail-closed challenge routing.
- npm-challenge-observer.ts / browser-auth-adapter.ts / keepassxc-passkey-provider.ts / windows-ui-automation-adapter.ts / authentication-broker.ts — the five-module passkey flow. `WindowsUIAutomationAdapter` is an **optional experiment** (off by default) that automates the KeePassXC confirmation window; it is not an official KeePassXC signing API and weakens human confirmation. See `project-context/specs/passkey-authentication-architecture-spec.md`.
- keepass-adapter.ts — injectable, read-only KeePassXC adapter contract.
- webauthn-bridge.ts — WebAuthn input/credential validation contracts; automation is disabled.
- npm-exec.ts — versioned managed npm command catalog and process-boundary policy.
- manifest.ts / capability.ts — manifest planning and time-bound approval capability checks.
- scheduler.ts / scheduler-store.ts — durable batch state and reconciliation model.
- registry-read-boundary.ts — real read-only Registry read-back for reconciliation.
- write-path-router.ts / human-gated-executor.ts / write-argv-approval.ts — programmatic write-path seam with exact-argv approval (`NPM_PASSKEY_WRITE_APPROVAL`); human-in-the-loop, fail-closed, zero real writes from the CLI; hermetic full-chain test at `test/integration/write-path-full-chain.integration.test.ts`.
- preflight.ts / candidate.ts / stage-workflow.ts — immutable candidate and Stage-first workflow logic.
- trust-workflow.ts / oidc-workflow.ts — conservative Trust and workflow-template logic.
- status-workflow.ts — read-only local status and verification reports.

The public command edges currently inject recording/trapping implementations for the real external operations. Replacing those boundaries with native integrations is future work and requires real-service evidence.

## What is still missing

The next development work should be ordered by dependency and risk, rather than by CLI command count.

| Priority | Missing capability | Why it matters | Completion evidence |
| --- | --- | --- | --- |
| P0 | Real npm process adapter with TTY/PTY or ConPTY preservation | Opt-in `NPM_PASSKEY_REAL_EXEC=1` now launches a real local npm process via the PTY runner for cataloged read-only shapes; native authenticated npm still cannot happen because there is no provider ceremony wired | Prove TTY, exit code, signal, output and config isolation (done for `npm --version` locally); wire a real KeePassXC/WebAuthn provider into the challenge path |
| P0 | Password-bearing KeePassXC unlock path | Keyfile-only reads are integration-tested against an isolated local KDBX; the stdin/prompt path is BLOCKED/out of scope for Task 6 | Test password-bearing unlock through a documented secure TTY prompt with no secret persistence; prove redaction |
| P0 | Real WebAuthn ceremony | Passkey automation is disabled by design; a real system-Edge WebAuthn assertion is integration-tested, but an *automated* npm-origin ceremony is not, so this route stays off | User-authorized disposable npm account succeeds in headless Chromium with Origin/RP ID/challenge/credential checks |
| P0 | Real Registry read/write adapters | Read paths are real behind `NPM_PASSKEY_REAL_STAGE=1`, and writes are real but only through the manual `auth challenge --` gate; there is still no programmatic write adapter wired into the default public CLI | Separate opt-in integration tests prove read-back, digest identity and safe UNKNOWN_OUTCOME handling for a non-interactive write adapter |
| P0 | Batch operation executor | Opt-in `NPM_PASSKEY_BATCH_EXEC=1` now drives a bounded executor for cataloged read-only shapes (recording or real-local PTY runner); no authenticated/Registry write queue is executed | Restart/resume test with an isolated Registry adapter and no blind retry; never fabricate authenticated writes |
| P0 | Batch Registry reconciliation | `src/registry-read-boundary.ts` implements a real **read-only** Registry read-back (version, dist-tag, `dist.integrity` SRI) behind `NPM_PASSKEY_BATCH_RECONCILE=1`, wired into the public `resume` path; an `UNKNOWN_OUTCOME` resolves to not-applied / applied-verified / applied-digest-mismatch / registry-unavailable with no Registry **write** opened. Proven with a recorded adapter plus the existing Scheduler reconcile unit/integration coverage | Prove a tarball-download SHA-256 digest reader so an exact `sha256:` approved digest can be compared (npm metadata exposes only sha512 SRI); a live disposable-package read-back run |
| P1 | Batch write execution path | `src/write-path-router.ts` is a structural risk-class router behind `NPM_PASSKEY_BATCH_WRITE=1` + `NPM_PASSKEY_REAL_CHALLENGE=1`: reads keep using the catalog executor; writes route to `src/human-gated-executor.ts` only through a fail-closed gate. argv comes only from the explicit `NPM_PASSKEY_WRITE_APPROVAL` document (`src/write-argv-approval.ts`, exact argv bound to operation/catalog/package, secret/newline rejected); catalog write shapes stay `unsupported`, so the public CLI still executes zero writes and automates zero passkey confirmations. Hermetic full-chain test (`test/integration/write-path-full-chain.integration.test.ts`) proves gates, no-replay reconciliation and digest-mismatch quarantine | Drive one disposable-package run end to end through the human-gated executor with real Registry read-back and a human passkey (`devnotes/P1-real-service-runbook.md`) |
| P1 | Real npm Stage and Trusted Publisher lifecycle | Stage reads are real behind `NPM_PASSKEY_REAL_STAGE=1`; Stage writes (publish/approve/reject) and Trusted Publisher creation are real, but only through the manual `auth challenge --` gate. A programmatic `stage-cli-adapter` maps real `npm stage`/`npm view` behind explicit write opt-ins and a disposable-package allowlist, but is not wired into the default public CLI, and `trust revoke` cleanup for disposable packages is still missing | A disposable-package Stage lifecycle driven end to end by a non-interactive adapter, plus Trust revoke cleanup |
| P1 | OIDC workflow file installation and end-to-end run | A bounded writer persists the checked template to a safe `.github/workflows/*.yml` path behind `NPM_PASSKEY_WORKFLOW_WRITE=1` + `NPM_PASSKEY_WORKFLOW_PATH`. The template was pushed to a disposable repository and executed by a GitHub-hosted runner; a real YAML-parse defect and a real npm positional-argument defect were found and fixed on the way. **Run `46377122358` then succeeded end to end** through native npm OIDC (no `NPM_TOKEN`), with signed provenance in the sigstore log, and this tool read the staged artifact back | Two platform constraints, not code gaps: provenance needs a public source repo, and a staged version still needs `npm stage approve` (passkey) to become published |
| P1 | Installable CLI distribution | `bin`/`files`/`build`/`prepack` + `tsconfig.build.json` wired; `npm pack`, local install and global install verified with a runnable `npm-passkey-publisher` bin; published publicly as `0.1.0` on 2026-12-02 after user authorization | Add macOS real verification and keep the release policy current |
| P1 | CI with real-service gates | `.github/workflows/ci.yml` runs the full local gate on Linux/Windows; no real Registry/OIDC gate is wired | Add opt-in real npm Registry/OIDC gate jobs to the existing CI workflow |
| P2 | Remaining npm command families | Most package/profile/token/team/organization shapes are unsupported | Add each operation only with versioned upstream evidence, risk classification and contract + real tests |
| P2 | Cross-platform support | Linux and Windows are covered by the CI full gate; macOS is still unmeasured | Add macOS matrix with real KeePassXC and browser coverage |
| P2 | Release and upgrade lifecycle | No installable release artifact or compatibility migration policy exists | Reproducible release artifact, version policy, upgrade tests and rollback notes |

A practical next milestone is **one end-to-end authenticated read-only npm operation**, followed by one controlled Stage write against a disposable package. This validates the real process, KeePassXC, and WebAuthn boundaries before enabling destructive or bulk operations.

## Security model and limitations

Implemented policy boundaries, verified locally or through contract tests:

- Unknown and unsupported authentication challenges fail closed.
- Provider inventory and auth self-test do not read credentials or perform a ceremony.
- Secret-bearing arguments and environment values are rejected before the process boundary.
- Child environments are restricted by an explicit allowlist.
- Output is redacted before reaching the CLI.
- Batch approval is bound to a manifest hash, operation set, artifact digest and expiry.
- Frozen candidate digests are checked before a publish workflow can advance.
- Stage and Trust write boundaries are recording/trapping implementations in the public CLI.
- OIDC templates enforce least-privilege workflow permissions and do not generate persistent npm write tokens.
- Unknown post-write outcomes are not retried, rolled back, or republished automatically.

These tests verify local program behavior. They are not a production security audit and do not prove password-bearing KeePassXC, browser, npm, Registry, or GitHub behavior; keyfile-only KeePassXC reads are integration-tested against an isolated local CLI/KDBX.

Never store KDBX passwords, Passkey private keys, TOTP secrets, OTP values, npm tokens, WebAuthn assertions, cookies, or OIDC tokens in repository files, manifests, logs, argv, environment variables, or persistent application state.

## Documentation map

- [Phase gates](docs/phase-gates.md) — phase-by-phase completion evidence and blockers.
- [Public file allowlist](docs/public-file-allowlist.txt) — exact tracked-file boundary.
- [Source notice template](docs/source-notice-template.txt) — GPL source header.
- [Developer notes](devnotes/DEVNOTES.md) — architecture, local development, decisions and handover notes.

## Development and verification

1. Use the measured Node/npm baseline unless a compatibility change is explicitly under test.
2. Run the full local check list above.
3. Keep every new capability fail-closed until its external boundary has evidence.
4. Add or update tests before changing command status or documentation claims.
5. Keep the README command matrix synchronized with generated CLI help; test/contract/docs-truth.test.ts enforces this.
6. Keep docs/public-file-allowlist.txt exactly synchronized with tracked files; the C-16 test enforces both missing and stale entries.
7. Add SPDX-License-Identifier: GPL-3.0-or-later to every hand-written source file.
8. Use small, reviewable commits and never include credentials, personal data, machine-specific paths, or local agent instructions.

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
