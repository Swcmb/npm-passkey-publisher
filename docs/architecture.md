# Architecture

## Current implementation boundary

npm-passkey-publisher is currently a local-first CLI prototype. Its architecture deliberately separates deterministic workflow logic from external effects. The separation is implemented and contract-tested; the real npm, KeePassXC, browser, Registry, and GitHub adapters are not connected.

The current public command path is:

1. `src/cli.ts` parses process arguments and starts the CLI.
2. `src/commands.ts` owns the visible command registry, help output, status labels, and routing.
3. Command-specific edge modules construct validated requests and inject dependencies into pure workflow modules.
4. Workflow modules classify outcomes, enforce policy, calculate digests, and return structured results.
5. Test and recording boundaries stand in for external processes and services. Write-capable boundaries trap/refuse writes.

This is an intentional safety boundary. A successful unit or contract test proves the local decision logic against its supplied dependencies; it does not prove interoperability with npm or a real authenticator.

## Module map

| Area | Main files | Current responsibility |
|---|---|---|
| CLI and routing | `src/cli.ts`, `src/commands.ts` | Parse and route the public command shapes; render help and structured results |
| Configuration | `src/config.ts` | Validate non-secret local configuration and reject unsafe values |
| Environment | `src/doctor.ts`, `src/doctor-probes.ts`, `src/doctor-edge.ts` | Offline snapshot by default; all real-probe implementation is isolated in `doctor-probes.ts` and injected through `doctor-edge.ts`; the CLI never imports it directly |
| Authentication | `src/auth.ts`, `src/challenge-router.ts`, `src/auth-edge.ts` | Model provider inventory and fail-closed challenge classification |
| KeePassXC | `src/keepass-adapter.ts` | Define a read-only, injectable inspection boundary; live CLI/database verification remains pending |
| WebAuthn | `src/webauthn-bridge.ts` | Validate a constrained, injected ceremony model; no real browser or signature operation is connected |
| npm execution | `src/npm-exec.ts`, `src/exec-edge.ts` | Define the versioned npm command catalog and a recording process-runner boundary |
| Package scanning | `src/scan.ts`, `src/preflight.ts` | Inspect local package metadata, Git identity, dry-run pack evidence, and fail-closed preflight results |
| Batch planning | `src/manifest.ts`, `src/batch-plan-edge.ts` | Validate manifests, canonicalize them, calculate risk, and bind approvals to digests |
| Batch scheduling | `src/scheduler.ts`, `src/scheduler-state.ts`, `src/scheduler-store.ts` | Model durable state transitions, serialized execution, and reconciliation through injected boundaries |
| Publish and Stage | `src/stage-workflow.ts`, `src/stage-boundaries.ts`, `src/publish-edge.ts` | Enforce candidate-digest and Stage approval gates using recording/trapping boundaries |
| Trusted Publisher | `src/trust-workflow.ts`, `src/trust-boundaries.ts`, `src/trust-evidence.ts` | Model conservative discovery, conflict handling, and stage-only Trust policy |
| OIDC | `src/oidc-workflow.ts`, `src/workflow-edge.ts` | Generate a local workflow template and statically check its permissions and action references |
| Status and verification | `src/status-workflow.ts`, `src/status-edge.ts` | Read local durable state and report unavailable external evidence as pending |
| Security | `src/redact.ts`, `src/capability.ts`, `src/evidence-gate.ts` | Redact sensitive output, validate short-lived approvals, and enforce evidence gates |

## Data and process boundaries

### Local state

The scheduler store persists run and operation state locally. The public status and verification commands read this state. A local state record is not proof that an operation reached npm or that a Registry postcondition was observed.

Configuration is non-secret JSON. Secret material is intentionally excluded from config, manifests, logs, and scheduler records.

### External processes

The current public **exec --** route uses a recording stand-in runner. The codebase does not yet provide a production npm process launcher with PTY/ConPTY preservation. KeePassXC inspection is also injected and does not establish that a real **keepassxc-cli** process can unlock and read a test database.

### Browser and WebAuthn

The current WebAuthn module is a deterministic validation/ceremony model with injected browser, temporary-store, and assertion dependencies. No Playwright dependency or connected headless Chromium authenticator is shipped. No real npm-origin assertion has been observed.

### Registry and GitHub

Publish, Stage, and Trust workflows use recording or trapping boundaries. The OIDC generator creates a template string and checks it locally; it does not write a workflow file, call GitHub, start an Actions run, or publish a package.

## Intended production integration

The production architecture should preserve the existing pure workflow modules and replace only their boundary implementations:

| Adapter | Required production behavior | Gate before enabling |
|---|---|---|
| Environment probe | Inspect executable paths and versions, Registry identity, KeePassXC availability, and browser availability with bounded timeouts | OS-specific integration tests and truthful evidence sources |
| KeePassXC adapter | Invoke the real CLI, collect unlock input through a masked secure prompt, inspect only approved fields, and keep secret material out of argv/env/logs/files | Isolated test KDBX plus real CLI verification |
| WebAuthn adapter | Use an actual supported authenticator path for the npm RP; validate origin, RP ID, challenge, credential identity, signature, user presence/verification, and cleanup | User-authorized real npm WebAuthn challenge |
| npm process runner | Start the exact supported npm executable with TTY semantics preserved; isolate child environment/config and redact output | Real npm integration tests on each supported OS |
| Registry adapter | Perform explicit read operations and bounded post-write read-back; report source, timestamp, and uncertainty | Disposable test package and real Registry evidence |
| Batch executor | Connect approved manifest operations to real adapters, serialize writes, and reconcile unknown outcomes before any retry | Restart/reconciliation tests plus authorized sandbox run |
| GitHub/OIDC adapter | Write only reviewed workflow templates and verify a GitHub-hosted Stage publish | Disposable package, repository, workflow, and separate user authorization |

Do not replace an injected boundary with a live adapter by merely changing a default implementation. Each adapter needs a contract, security tests, timeout behavior, real integration tests, and an independently reviewable enablement gate.

## Non-goals

The architecture must not bypass npm 2FA, create persistent bypass-2FA write tokens, impersonate private Registry APIs, export KeePassXC secrets to persistent files, accept arbitrary WebAuthn origins/RP IDs, or retry an uncertain publish/approval/revocation automatically.
