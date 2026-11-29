SPDX-License-Identifier: GPL-3.0-or-later

# npm-passkey-publisher

CLI-first npm authentication broker and release orchestrator, designed around npm CLI, KeePassXC, WebAuthn, Stage-first publishing, and Trusted Publisher/OIDC.

> **Project status: local prototype, not an end-to-end publishing tool.**
>
> The repository contains command routing, deterministic workflow logic, local state handling, security policies, and extensive unit/contract tests. The public CLI does not currently complete a real npm Passkey ceremony, invoke a real authenticated npm process, perform a real Registry write, configure a real Trusted Publisher, or publish through OIDC. All real-service gates remain PENDING. Do not use this prototype with production accounts or packages.

## What exists today

- A typed CLI registry with 44 visible command shapes and explicit status/effect reporting.
- Local configuration validation, offline doctor snapshots, local status, and read-only verification.
- Challenge classification, provider inventory, secret redaction, fail-closed policy checks, and manifest-bound approval models.
- Package scan and publish preflight logic, including package metadata, Git remote checks, dry-run pack evidence, and candidate digest handling.
- Batch manifest planning and a durable scheduler state model.
- Stage, Trusted Publisher, OIDC, and publish workflow logic with explicit recording/trapping boundaries.
- Unit, contract, integration, security, WebAuthn-contract, phase-gate, and end-to-end test suites.

These capabilities are local implementation and contract evidence. The current state of each subsystem is detailed in [Feature status](docs/feature-status.md) and [Architecture](docs/architecture.md).

## Quick start

### Requirements

The only measured reference environment currently recorded by this repository is:

- Windows 11 x64 (win32 10.0.26100)
- Node.js v24.22.2
- npm 11.19.1

Other operating systems and versions are unverified. KeePassXC CLI and browser/WebAuthn integration have not been exercised in the reference environment.

### Install dependencies

Clone the repository and run:

```sh
npm ci
```

### Run the CLI from the checkout

```sh
npm run cli -- --help
npm run cli -- doctor
npm run cli -- config validate
npm run cli -- status
```

The package is currently marked `private: true` and does not define a distributable `bin` entry or release build. Use the repository npm script; global installation and end-user package distribution are not available yet.

### Offline behavior

The scripts listed below are local/offline checks. They do not authenticate with npm, launch a browser, unlock a real KeePassXC database, call a Registry endpoint, invoke GitHub Actions, or perform a remote write.

The `scan` path may run local package inspection and `npm pack --dry-run`. The public `exec --` route uses a recording runner, not a real npm child process.

## Compatibility matrix

Only the versions below have been measured in the reference Windows environment. Everything else is untested/unverified.

| Component | Measured version/state | Evidence |
|---|---|---|
| Node.js | v24.22.2 | Local reference environment; package engine pin; doctor benchmark |
| npm | 11.19.1 | Local reference environment; package engine pin; doctor benchmark |
| OS | Windows 11 (win32 10.0.26100, x64) | Local reference environment |
| KeePassXC CLI | Untested/unverified | Not found on the reference PATH; adapter tests use an injected fake |
| KeePassXC database | Untested/unverified | No real KDBX unlock/read test recorded |
| Browser / WebAuthn | Untested/unverified | Bridge tests use injected dependencies; no real challenge completed |
| Playwright | Not installed | No Playwright runtime integration is shipped |
| Linux / macOS | Untested/unverified | No platform integration evidence recorded |

Node.js 24.x minor updates, npm 12.x, and Playwright 1.61+ are candidates for later verification, not currently supported versions.

## Doctor performance baseline

One offline-local benchmark run on 2026-11-28 used 50 samples on the reference Windows environment:

```text
mode=offline-local
sample_count=50
median_ms=0.0264
p95_ms=0.0812
min_ms=0.0206
max_ms=0.6077
environment: win32 10.0.26100 x64, Node v24.22.2, npm 11.19.1
threshold: assumed 5s - NOT YET ACCEPTED
network-probes: disabled
```

A same-day rerun measured median 0.0229 ms and p95 0.1001 ms. These figures describe an offline snapshot operation, not the time required to probe or authenticate against external services. The 5-second target remains an assumption pending an explicit maintainer decision.

## Supported command matrix

Command status is defined by the source registry in `src/commands.ts`. The README matrix is checked against generated CLI help by `test/contract/docs-truth.test.ts`.

Status meanings:

- `available`: local or recording-boundary implementation exists. It does not imply real npm, browser, KeePassXC, Registry, or GitHub integration.
- `planned`: declared command family with no implementation.
- `unsupported`: the exact shape is rejected without automated side effects and exits with code 4.

Exit codes: 0 success, 1 operational failure, 2 usage/config error, 3 policy block, 4 user action/unresolved.

### CLI commands (`npm-passkey <command>`)

Every command marked `available` below is available only at its local/recording boundary. The public CLI performs no real remote write. `planned` and `unsupported` shapes have no side effects and exit 4. Run `npm run cli -- --help` for exact inputs and confirmation requirements.

| Command | Status | Effects |
| --- | --- | --- |
| `setup` | available | local config write: validates then writes non-secret JSON; no child process or remote write |
| `config validate` | available | pure read-only config validation |
| `doctor` | available | read-only local environment snapshot; no external probes |
| `status` | available | read-only local overview of account references, config, credentials, batch runs and Trust records; no remote writes |
| `status <runId>` | available | read-only status aggregation over persisted local state |
| `auth test` | available | read-only local classifier/routing self-check; no child process, browser or WebAuthn ceremony |
| `auth list` | available | read-only provider type inventory; no secrets, child processes or remote writes |
| `exec -- <npm args>` | available | mock/contract npm-exec boundary with a recording stand-in runner; no real npm process or registry write |
| `scan <dir>` | available | read-only local preflight with `npm pack --dry-run`; writes sanitized inventory only to an explicit local `--output` path |
| `batch plan <manifest>` | available | read-only manifest validation, canonical hash, risk classification and dry-run report |
| `batch run` | available | durable local run record only; real scheduler execution stays programmatic-only |
| `resume <id>` | available | read-only reconciliation verdict of an existing run; no blind retry |
| `cancel <id>` | available | marks queued operations SKIPPED; no rollback claim |
| `verify --batch <id>` | available | read-only postcondition verification; without a connected gate the real gate stays PENDING |
| `publish bootstrap` | available | in-memory frozen candidate + pure Stage-first workflow; stops at NEEDS_USER_ACTION (exit 4), zero writes |
| `publish direct` | available | in-memory frozen candidate + pure direct-first workflow; stops at NEEDS_USER_ACTION (exit 4), zero writes |
| `publish stage` | available | in-memory frozen candidate + pure Stage-first workflow; stops at NEEDS_USER_ACTION (exit 4), zero writes |
| `stage list` | available | read-only Stage list via recording boundary; zero remote writes |
| `stage inspect` | available | read-only per-ID Stage inspect via recording boundary; zero remote writes |
| `stage approve` | available | re-hash + six-field approval summary, then a trapping write boundary; default exit 4, zero writes |
| `stage reject` | available | per-ID rejection behind a separate destructive confirmation; default exit 4, zero writes |
| `trust apply <package>` | available | stage-only Trust apply via recording boundary + conflict stop; default exit 2, zero writes; `--allow-publish` never generated |
| `trust list` | available | read-only Trust list via recording boundary; zero remote writes |
| `trust verify <package>` | available | read-only Trust verify via recording boundary; zero remote writes |
| `trust revoke <package>` | available | FR-19 read-only findings — never mutates existing Trust; default exit 2, zero writes |
| `workflow generate` | available | pure local least-privilege OIDC workflow template from caller-supplied reviewed full SHAs; no file write or real publish |
| `token` | planned | no side effects today |
| `package` | planned | no side effects today |
| `profile` | planned | no side effects today |
| `token list` | unsupported | declared for coverage only; no upstream evidence, exit 4 |
| `token create` | unsupported | FR-20 forbids long-lived npm write tokens; exit 4 |
| `token revoke` | unsupported | declared for coverage only; no upstream evidence, exit 4 |
| `package access` | unsupported | declared for coverage only; no upstream evidence, exit 4 |
| `package owner` | unsupported | declared for coverage only; no upstream evidence, exit 4 |
| `package deprecate` | unsupported | declared for coverage only; no upstream evidence, exit 4 |
| `package dist-tag` | unsupported | declared for coverage only; no upstream evidence, exit 4 |
| `package unpublish` | unsupported | destructive and declared for coverage only; exit 4 |
| `profile get` | unsupported | declared for coverage only; no upstream evidence, exit 4 |
| `profile set` | unsupported | declared for coverage only; no upstream evidence, exit 4 |
| `2fa enable` | unsupported | declared for coverage only; no upstream evidence, exit 4 |
| `owner ls` | unsupported | declared for coverage only; no upstream evidence, exit 4 |
| `team create` | unsupported | declared for coverage only; no upstream evidence, exit 4 |
| `org members ls` | unsupported | declared for coverage only; no upstream evidence, exit 4 |
| `view dist-tags` | unsupported | beyond supported view-version shape; exit 4 |

Legacy hidden aliases (`verify <runId>`, bare `inspect`/`approve`/`reject`/`list`/`revoke`) route to canonical commands but are not listed in generated help.

### Managed npm execution catalog (`exec --` allowlist, catalog v2)

`supported` means the exact argument shape is allowlisted and contract-tested against an injected process runner. No real npm process, authenticated session, Registry call, or WebAuthn challenge has been executed through this boundary. Unsupported shapes fail closed.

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
| `npm stage inspect <stage-id>` | stage | unsupported | native-session | read-only |
| `npm stage approve <stage-id>` | stage | unsupported | user | state-changing |
| `npm stage reject <stage-id>` | stage | unsupported | user | destructive |
| `npm stage download <stage-id>` | stage | unsupported | native-session | read-only |
| `npm trust apply <package> <repository> <workflow>` | trust | unsupported | native-oidc | state-changing |
| `npm trust list` | trust | unsupported | native-session | read-only |
| `npm trust verify <package>` | trust | unsupported | native-session | read-only |
| `npm trust revoke <package>` | trust | unsupported | user | destructive |
| `npm token list` | tokens | unsupported | native-session | read-only |
| `npm owner ls <package>` | owners | unsupported | native-session | read-only |
| `npm team create <team>` | teams | unsupported | native-session | state-changing |
| `npm org members ls <org>` | organizations | unsupported | native-session | read-only |
| `npm view <package> dist-tags` | registry-reads | unsupported | none | read-only |

Catalog entries carry upstream source references to the npm 11.19.1 CLI documentation. Only the three entries labeled supported are available through the managed contract boundary. The manual-only execution design is not exposed as an automated public CLI path.

## Security model

The current code and tests enforce these local boundaries:

- **Fail-closed challenge routing:** unknown challenge kinds are policy-blocked (exit 3); no automatic provider fallback is attempted.
- **Secret-channel isolation:** secret-bearing argv and environment values are rejected before managed process creation; child environments are allowlisted; output is redacted.
- **KeePassXC secret handling:** the adapter accepts unlock input only through an injected masked prompt; live KeePassXC operation remains unverified.
- **Frozen artifact authorization:** publish workflows bind approvals to an immutable candidate digest; missing read-back yields UNKNOWN_OUTCOME, and digest mismatch blocks automatic retry/rollback/republish.
- **Stage/Direct gates:** writes remain disabled until first-Stage placeholder behavior and no-repack evidence are established and a real test is separately authorized.
- **Trust policy:** conflicts stop automation; the design is stage-only; existing Trust entries are not automatically revoked.
- **OIDC least privilege:** generated templates require GitHub-hosted runners, minimal permissions, reviewed full Action SHAs, and no persistent npm write token.
- **Explicit command catalog:** unsupported or unlisted npm command shapes are rejected by the managed boundary.

These controls have been exercised by local tests with injected dependencies. They have not been validated against a real external attacker or live service.

## Experimental gates

Every real-service outcome below is PENDING. Contract tests, recording outputs, and generated templates cannot satisfy these gates.

| Gate | Local evidence | Real-service status |
|---|---|---|
| Passkey / WebAuthn | Injected challenge validation and cleanup contracts | PENDING: real npm WebAuthn challenge with sanitized Origin, RP ID, freshness, credential, and cleanup evidence |
| KeePassXC | Injected adapter and secure-input policy tests | PENDING: real KeePassXC CLI with isolated KDBX |
| npm process/auth | Catalog and recording-runner contract tests | PENDING: real npm child process with TTY semantics and a disposable account |
| Stage publish | Candidate digest and Stage workflow contracts | PENDING: official placeholder/no-repack evidence plus real Stage write and Registry read-back |
| Direct publish | Separate direct-first policy path | PENDING: separate user authorization and real disposable-package test |
| Trusted Publisher | Conflict handling and stage-only policy contracts | PENDING: real Trust discovery and configuration |
| OIDC | Local template generation and static policy checks | PENDING: GitHub-hosted OIDC Stage publish with Registry postcondition |

## Safe test procedure

Real-service tests must use disposable npm accounts, disposable packages, and isolated KeePassXC test databases. Never use a production package or account for initial integration.

1. Keep offline/local checks as the default.
2. Start a real-service test only after a separate explicit user authorization.
3. Capture sanitized evidence with source and timestamp.
4. Verify Registry postconditions after any possible write.
5. On UNKNOWN_OUTCOME or POSTCONDITION_MISMATCH, stop and reconcile manually. Never blindly retry, rollback, or republish.

## Documentation map

- [Feature status](docs/feature-status.md): what works, what is contract-only, and what is missing.
- [Architecture](docs/architecture.md): current module and process boundaries, plus production adapter requirements.
- [Implementation roadmap](docs/roadmap.md): prioritized implementation work and definition of done.
- [Phase gates](docs/phase-gates.md): phase entry/exit evidence and PENDING real-service gates.
- [Public file allowlist](docs/public-file-allowlist.txt): every tracked public repository file.
- [Source notice template](docs/source-notice-template.txt): GPL source header.

## Development and verification

Install with `npm ci`, then run the local gates:

```sh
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
```

All commands must exit 0 before a documentation or implementation PR is considered ready. These suites validate local code and injected boundaries; they do not execute the real-service gates listed above.

There is currently no GitHub Actions workflow in the repository. The full gate is therefore a maintainer-run local procedure, not an automatically enforced pull-request check.

## Contributing

1. Keep each change small and independently testable.
2. Run the relevant test before committing a task; run the full local gate before opening a PR.
3. Add the GPL SPDX header to every hand-written source file.
4. Update the public file allowlist whenever tracked files are added, moved, or deleted.
5. Keep the README command matrix synchronized with generated CLI help and the source npm catalog.
6. Never describe a mock, contract test, local recording, or template as real npm/Passkey/Registry/KeePassXC/OIDC evidence.
7. Use Conventional Commits with an `[AI]` trailer for agent-authored changes.
8. Push verified commits regularly. Do not force-push or rewrite public history without explicit authorization.

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
