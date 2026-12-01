# Architecture

## What this document records

This file describes the **as-built** architecture. Its job is to keep three
categories separate, because they are constantly conflated elsewhere:

1. **Connected real (opt-in) boundaries** — code that really spawns npm, really
   dispatches a browser, really reads the Registry, or really writes a workflow
   file, each behind an explicit opt-in flag.
2. **Interface abstractions with no real driver** — an interface or contract
   exists, the default is fail-closed, and the real implementation is *not* in
   the repository. A contract test proves the seam, not the integration.
3. **Unimplemented capabilities** — no adapter exists at all; the path is
   blocked by a documented prerequisite.

"Available" in CLI help means category 1 or 2 at its documented boundary. It is
never evidence of category 3.

## Current public command path

1. `src/cli.ts` parses process arguments and starts the CLI.
2. `src/commands.ts` owns the visible command registry, help output, status
   labels, and routing.
3. Command-specific edge modules (`*-edge.ts`) construct validated requests and
   inject dependencies into pure workflow modules.
4. Workflow modules classify outcomes, enforce policy, calculate digests, and
   return structured results.
5. External effects run through an injected boundary. **By default** that
   boundary is a recording/trapping stand-in; **specific opt-in flags** swap in
   a real adapter (see the tier table below).

This seam is the safety boundary: a unit or contract test proves the decision
logic against the dependency you supplied, not interoperability with the real
service. Real-service facts are recorded in `docs/phase-gates.md` and
`docs/feature-status.md`, not inferred here.

## Tier 1 — connected real boundaries (opt-in)

These are real implementations. Each is disabled by default and enabled only by
an explicit environment flag or an injected port, so the default public CLI stays
fail-closed.

| Boundary | Files | Real behavior | Opt-in gate |
|---|---|---|---|
| Real npm 2FA challenge route | `src/real-challenge.ts`, `src/npm-pty-stream.ts`, `src/npm-pty-runner.ts`, `src/auth-passkey-edge.ts` | Runs the given npm command under a real PTY/ConPTY, extracts npm's real Web OTP `authUrl`, dispatches it to a **system-installed** Edge/Chrome, and lets npm poll its own `doneUrl`. | `NPM_PASSKEY_REAL_CHALLENGE=1` (+ `NPM_PASSKEY_CHALLENGE_BROWSER=edge\|chrome`). Default = `NOT_ATTEMPTED`. |
| Browser dispatch | `src/browser-auth-adapter.ts` | Hands the WebAuthn ceremony to KeePassXC-Browser inside a real system browser. Default port is fail-closed (no browser launched). | An injected real `BrowserPort`. Never bundled Chromium. |
| npm process runner | `src/npm-pty-runner.ts` | Spawns the installed npm CLI in a worker-owned PTY: TTY semantics, argv-array/no-shell, env allowlist, timeout/kill, ANSI strip, redaction. | `NPM_PASSKEY_REAL_EXEC=1` (read-only shapes) / `NPM_PASSKEY_REAL_PTY_INTEGRATION=1` (tests). |
| Stage read paths | `src/stage-cli-adapter.ts` | Real `npm stage list/view/download --json` and `npm view` over the PTY runner, fail-closed output parsing. | `NPM_PASSKEY_REAL_STAGE=1` (`allowWrites:false`). |
| Stage/Registry adapter (programmatic) | `src/stage-cli-adapter.ts` | Real `npm stage publish/approve/reject` behind an explicit `allowWrites` + disposable-package allowlist. **Not wired into the public CLI**; reached in practice through `auth challenge --`. | Programmatic seam; `allowWrites` + allowlist. |
| Batch write-path router + human-gated executor + argv approval (programmatic) | `src/write-path-router.ts`, `src/human-gated-executor.ts`, `src/write-argv-approval.ts` | The router sends read-only ops to the catalog executor and gates writes behind two env flags; the write executor runs approved argv through `runRealChallenge` (real PTY + system browser + **human** passkey confirmation) and never automates UIA. The only argv source is the explicit `NPM_PASSKEY_WRITE_APPROVAL` document, which binds verbatim argv to operation/catalog/package and rejects secrets/newlines/mismatches. Catalog write shapes stay `unsupported`, so the public CLI executes zero real writes and every write is `blockedByPolicy` absent a valid approval document. | `NPM_PASSKEY_BATCH_WRITE=1` + `NPM_PASSKEY_REAL_CHALLENGE=1` + a valid `NPM_PASSKEY_WRITE_APPROVAL`; a human still confirms the passkey in `runRealChallenge`. |
| KeePassXC CLI read | `src/keepass-real-cli.ts`, `src/keepass-adapter.ts` | Real keyfile-only `keepassxc-cli` read against a local KDBX (integration-tested). | Injected real runner; password-bearing path not implemented. |
| OIDC workflow writer / direct opt-in | `src/workflow-writer.ts`, `src/oidc-workflow.ts` | Generates a reviewed least-privilege YAML string, runs 9 mode-aware static checks (incl. `yamlSafety`), and persists it only to a single safe `.github/workflows/*.yml` path. Default `stage-only` emits `npm stage publish --provenance`; explicit `publishMode:'direct'` emits exactly one `npm publish --provenance` (still passes all 9 checks, no stage publish mixed in). Direct is structural only: the real OIDC publish gate stays `PENDING`/manual, no package is made public by generation, and no real publish is executed. | `NPM_PASSKEY_WORKFLOW_WRITE=1` + `NPM_PASSKEY_WORKFLOW_PATH` for writes; `publishMode:'direct'` in `NPM_PASSKEY_WORKFLOW_INPUT` opts into the direct template. No-overwrite default. |
| Doctor probes | `src/doctor-probes.ts` (injected via `doctor-edge.ts`) | Bounded local version probes (node/npm/KeePassXC CLI/browser/git), 5s timeout, allowlisted env, structured evidence. | `NPM_PASSKEY_DOCTOR_PROBE_MODE=local`. |

What Tier 1 does **not** claim: the passkey confirmation itself is always a
**human step** in the KeePassXC desktop app. The tool observes the challenge and
dispatches the browser; it never fabricates an assertion or captures a token.
See the "Passkey" row in `docs/feature-status.md`.

## Tier 2 — interface abstractions with no real driver

The contract and the fail-closed default exist; the real driver does not. A green
contract test here is **not** an integration.

| Component | File | What exists | What is missing |
|---|---|---|---|
| `WindowsUIAutomationAdapter` | `src/windows-ui-automation-adapter.ts` | A `UiaDriver` interface plus an optional injected driver; every result carries `weakensHumanConfirmation: true` / `notOfficialKeePassApi: true`. | No concrete UI Automation driver in the repo. Adding one is a project red line (it weakens human-in-the-loop passkey confirmation) and is frozen at spec stage. |
| `KeePassXCPasskeyProvider` | `src/keepassxc-passkey-provider.ts` | Describes a real KDBX passkey; `signingCapability = 'browser-extension-only'`. | Deliberately exposes **no `sign()`** — KeePassXC has no official programmatic signing API; signing only happens in the desktop app after a user confirms. |
| WebAuthn headless PoC | `src/webauthn-headless-poc.ts` | Injectable boundary: launcher-URL allowlist, EOTP `authUrl`/`doneUrl` observation, PEM→base64url adaptation, async manual-confirm gate. | Fakes only; real npm-origin challenge not wired to the public CLI. |
| Real WebAuthn factory | `src/webauthn-playwright-real.ts` | System-installed Chrome/Edge (no bundled Chromium) + Playwright Credentials virtual authenticator; real ECDSA P-256 assertion verified against the seeded SPKI key. | The RP page is faked via `page.route()`; no real npm `authUrl` drives it, and it is not in the public CLI path. |
| OTP-injection bridge | `src/npm-otp-injection.ts` | Two-gate npm-prompt detection, one-shot broker-code write to PTY stdin, echoed-code scrub. | Live npm prompt text and `term.write()` remain contract-only assumptions; not reachable from `runNpmExec`. |
| TOTP provider | `src/auth-broker.ts` | Real RFC 6238 code from a KeePassXC seed via the injected read-only adapter, dual fail-closed gates. | Real-CLI TOTP read and live npm 2FA not evidenced. Note: passkey-only npm accounts get a Web OTP, not a six-digit TOTP, so this cannot satisfy them. |
| Browser path selection | `src/browser-system-port.ts` | `browserCandidates(kind, platform, env)` yields per-platform candidate paths. | Path construction is pure; the real existence check/launch is elsewhere. (Fixed 2026-11-30 to build paths for the **target** platform, not the host.) |

## Tier 3 — unimplemented capabilities

No adapter exists; each is blocked by a stated prerequisite rather than a missing
flag.

| Capability | Why it is not present | Where it is tracked |
|---|---|---|
| Unattended passkey automation | Requires automating the KeePassXC confirmation window = desktop automation = weakening human confirmation. Frozen at spec stage pending a threat model, authorization model, default-off policy and an explicit `weakensHumanConfirmation` marker. | `docs/feature-status.md`, `project-context/specs/passkey-authentication-architecture-spec.md` |
| Programmatic Registry write adapter in the public CLI | Writes currently only happen through the interactive `auth challenge --` gate; no non-interactive write adapter is wired into the default CLI. | `docs/phase-gates.md` Phase 5 |
| Batch write execution / real Registry write reconciliation | `batch run` executes only cataloged **read-only** shapes (`NPM_PASSKEY_BATCH_EXEC=1`); writes stay a manual gate. A **read-only** Registry read-back (`src/registry-read-boundary.ts`, `NPM_PASSKEY_BATCH_RECONCILE=1`) is wired into `resume` to resolve `UNKNOWN_OUTCOME` (not-applied / applied-verified / applied-digest-mismatch / registry-unavailable), but there is no Registry **write** path or write-reconciliation. A structural write-path router (`src/write-path-router.ts`, `NPM_PASSKEY_BATCH_WRITE=1` + `NPM_PASSKEY_REAL_CHALLENGE=1`) routes writes to the programmatic `src/human-gated-executor.ts`, which still requires a human passkey confirmation through `runRealChallenge`; argv is sourced only from an explicit `NPM_PASSKEY_WRITE_APPROVAL` document (`src/write-argv-approval.ts`). Catalog write shapes stay `unsupported`, so no write executes and no UIA automation exists from the public CLI. | `docs/phase-gates.md` Phase 4 |
| Trust mutation and revoke cleanup | Trust creation is real only through `auth challenge --`; there is no programmatic Trust discovery/mutation or `trust revoke` cleanup for disposable packages. | `docs/phase-gates.md` Phase 6 |
| Password-bearing KDBX unlock | Keyfile-only reads are integration-tested; the password/stdin path is BLOCKED/out of scope. | `docs/phase-gates.md` Phase 3 |
| macOS support | Only Linux and Windows run the CI gate; macOS is unmeasured. | `docs/phase-gates.md`, compatibility matrix |

## Module map

| Area | Main files | Current responsibility |
|---|---|---|
| CLI and routing | `src/cli.ts`, `src/commands.ts` | Parse and route public command shapes; render help and structured results |
| Configuration | `src/config.ts` | Validate non-secret local configuration and reject unsafe values |
| Environment | `src/doctor.ts`, `src/doctor-probes.ts`, `src/doctor-edge.ts` | Offline snapshot by default; real probes isolated in `doctor-probes.ts`, injected through `doctor-edge.ts` |
| Authentication | `src/auth.ts`, `src/challenge-router.ts`, `src/auth-edge.ts`, `src/auth-broker.ts` | Provider inventory, fail-closed challenge classification, TOTP code provider (contract-only live path) |
| Passkey flow | `src/npm-challenge-observer.ts`, `src/browser-auth-adapter.ts`, `src/keepassxc-passkey-provider.ts`, `src/windows-ui-automation-adapter.ts`, `src/authentication-broker.ts` | Five-module passkey architecture; real challenge route via `src/real-challenge.ts` |
| KeePassXC | `src/keepass-adapter.ts`, `src/keepass-real-cli.ts` | Read-only contract plus keyfile-only real CLI/KDBX read |
| WebAuthn | `src/webauthn-bridge.ts`, `src/webauthn-headless-poc.ts`, `src/webauthn-playwright-real.ts` | Validation contract, injected PoC boundary, real system-browser factory |
| npm execution | `src/npm-exec.ts`, `src/exec-edge.ts`, `src/npm-pty-runner.ts`, `src/npm-pty-stream.ts`, `src/npm-otp-injection.ts` | Catalog + recording runner; opt-in real PTY runner; injected OTP bridge |
| Package scanning | `src/scan.ts`, `src/preflight.ts`, `src/candidate.ts` | Local metadata, Git identity, dry-run pack evidence, fail-closed preflight |
| Batch planning / execution | `src/manifest.ts`, `src/scheduler*.ts`, `src/batch-plan-edge.ts`, `src/batch-executor.ts` | Manifest planning, durable local state, bounded read-only executor; no remote write queue |
| Publish and Stage | `src/stage-workflow.ts`, `src/stage-boundaries.ts`, `src/stage-cli-adapter.ts`, `src/publish-edge.ts`, `src/stage-edge.ts` | Frozen-candidate and Stage gates; real read paths and a programmatic write adapter (not public) |
| Trusted Publisher | `src/trust-workflow.ts`, `src/trust-boundaries.ts`, `src/trust-evidence.ts`, `src/trust-edge.ts` | Conservative Trust policy; real creation via `auth challenge --`, recording otherwise |
| OIDC | `src/oidc-workflow.ts`, `src/workflow-edge.ts`, `src/workflow-writer.ts` | Generate + statically check YAML; bounded real file writer |
| Status and verification | `src/status-workflow.ts`, `src/status-edge.ts` | Read local durable state; report missing external evidence as pending |
| Security | `src/redact.ts`, `src/capability.ts`, `src/evidence-gate.ts` | Redact output, validate short-lived approvals, enforce evidence gates |

## Data and process boundaries

### Local state

The scheduler store persists run and operation state locally; status and verify
read it. A local state record is not proof that an operation reached npm or that
a Registry postcondition was observed. Configuration is non-secret JSON; secret
material is excluded from config, manifests, logs and scheduler records.

### External processes

The default **exec --** route uses a recording runner. `NPM_PASSKEY_REAL_EXEC=1`
swaps in the real PTY runner for cataloged **read-only** shapes; authenticated
writes still do not happen there — they go through `auth challenge --`.

### Browser and WebAuthn

The default WebAuthn module is a deterministic validation model with injected
dependencies. The real factory (`src/webauthn-playwright-real.ts`) uses a
system-installed Chrome/Edge; the relying-party page is faked offline. A real npm
`authUrl` is driven only by `auth challenge --`, and the passkey confirmation is a
human step.

### Registry and GitHub

Read paths are real behind `NPM_PASSKEY_REAL_STAGE=1`. Writes to the Registry
(Publish/Stage) and to npm Trust are real only through `auth challenge --`. The
OIDC generator builds and checks a template locally and can persist it to one safe
path; GitHub Actions runs it only after a human pushes it to a repository.

## Intended production integration

The production path should preserve the pure workflow modules and replace only
boundary implementations, one adapter at a time, each behind its own reviewed
enablement gate:

| Adapter | Required production behavior | Gate before enabling |
|---|---|---|
| Environment probe | Executable paths/versions, Registry identity, KeePassXC and browser availability, bounded timeouts | OS-specific integration tests and truthful evidence sources |
| KeePassXC adapter | Real CLI, masked secure unlock, approved fields only, no secrets in argv/env/logs/files | Isolated test KDBX + real CLI verification |
| WebAuthn adapter | Real supported authenticator for the npm RP; validate origin/RP ID/challenge/credential/signature/user presence; cleanup | User-authorized real npm WebAuthn challenge |
| npm process runner | Exact supported npm executable, TTY preserved, isolated child env, redacted output | Real npm integration tests per OS |
| Registry adapter | Explicit reads plus bounded post-write read-back with source/timestamp/uncertainty | Disposable test package + real Registry evidence |
| Batch executor | Connect approved manifest operations to real adapters, serialize writes, reconcile unknown outcomes before retry | Restart/reconciliation tests + authorized sandbox run |
| GitHub/OIDC adapter | Write only reviewed templates; verify a GitHub-hosted Stage publish | Disposable package/repo/workflow + separate user authorization |

Do not replace an injected boundary with a live adapter by merely changing a
default. Each adapter needs a contract, security tests, timeout behavior, real
integration tests, and an independently reviewable enablement gate.

## Non-goals

The architecture must not bypass npm 2FA, create persistent bypass-2FA write
tokens, impersonate private Registry APIs, export KeePassXC secrets to persistent
files, accept arbitrary WebAuthn origins/RP IDs, retry an uncertain
publish/approval/revocation automatically, or automate the passkey confirmation
window without an explicit, default-off, `weakensHumanConfirmation`-labelled spec.
