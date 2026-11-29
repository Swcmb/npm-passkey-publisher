SPDX-License-Identifier: GPL-3.0-or-later

# npm-passkey-publisher

CLI-first open-source npm authentication broker and release orchestrator.

Current state: the CLI is implemented and locally verified. The full command
registry (44 visible shapes) is derived from `src/commands.ts` and mirrored in
the [supported command matrix](#supported-command-matrix). Inspection commands
(`setup`, `config validate`, `doctor`, `status`, `verify`), the local planners
and read-only workflows (`auth test`, `auth list`, `scan`, `batch plan`/`run`/
`resume`/`cancel`, `exec --`, `publish *`, `stage *`, `trust *`, `workflow
generate`) are `available` at their local/contract boundary only. The public
CLI performs no real remote write: every write-capable workflow stops at a
user-action gate (exit 4) or reaches a recording/trapping boundary that refuses
the write, and always reports `realWrite=NONE` with a PENDING manual gate.
Native npm shapes lacking verified upstream evidence stay explicitly
`unsupported` (exit 4, zero side effects), including `token`, `package`,
`profile` management and the 15 concrete native npm families added for
coverage. Every real-service capability (real npm Passkey challenge, real
Stage publish, real Trusted Publisher mutation, real OIDC publish) remains
explicitly PENDING behind a separate user-authorized manual gate; contract and
mock results are never presented as real evidence.

## Setup

Requirements (see [Compatibility](#compatibility-matrix) for the tested matrix):

1. Install Node.js and npm matching the tested versions below.
2. Clone this repository, then run:

```sh
npm ci
```

3. Verify the local environment:

```sh
npm run cli -- doctor          # read-only environment snapshot, no external probes
npm run cli -- config validate # read-only config schema validation
npm run cli -- --help          # command list and exit-code semantics
```

All listed scripts (`cli`, `lint`, `typecheck`, `test:*`, `check:*`,
`benchmark:doctor`) run fully offline. No script contacts npm, a registry, a
browser, KeePassXC, or any remote service.

## Compatibility matrix

Only the versions below have actually been measured in this repository's
reference Windows environment. Everything else is **untested/unverified** and
is never claimed to work.

| Component | Tested version | Evidence |
| --- | --- | --- |
| Node.js | v24.22.2 | measured locally; `engines` field in `package.json`; `npm run benchmark:doctor` output |
| npm | 11.19.1 | measured locally; `engines` field in `package.json`; `npm run benchmark:doctor` output |
| OS | Windows 11 (win32 10.0.26100, x64) | measured locally; `npm run benchmark:doctor` output |
| KeePassXC CLI | untested/unverified | not exercised on the reference environment (`keepassxc-cli` was not found on PATH); adapter is contract-tested with an injected fake only |
| Browser (WebAuthn bridge) | untested/unverified | headless bridge is contract-tested with typed stubs; no real browser challenge ran |
| Playwright | untested/unverified | no Playwright dependency is installed; the experimental bridge design targets a later Playwright integration |

Candidates under consideration (not promises, never advertised as supported):
Node.js 24.x minor updates, npm 12.x, Playwright 1.61 or later. Each candidate
becomes supported only after the same measured evidence exists.

## Doctor performance baseline

Measured on the reference Windows environment (offline-local mode, 50
samples, `npm run benchmark:doctor`; one run on 2026-11-28):

```
benchmark:doctor mode=offline-local
sample_count=50
median_ms=0.0264
p95_ms=0.0812
min_ms=0.0206
max_ms=0.6077
environment: os=win32 10.0.26100 arch=x64 node=v24.22.2 npm=11.19.1
threshold: assumed 5s - NOT YET ACCEPTED
manual-windows-gate: PENDING
network-probes: disabled; no npm account, Passkey, KeePassXC, browser, OIDC, or remote write probe ran
```

The 5-second latency target is an assumption. It is accepted or revised by the
maintainer only after measurement plus a recorded decision; it is NOT yet an
accepted threshold. A same-day re-run measured median 0.0229 ms, p95 0.1001 ms,
min 0.0203 ms, max 0.6635 ms — per-run values vary at this scale, so a single
run's numbers evidence the magnitude, not a fixed constant. (An earlier
2026-11 run on the same environment measured median ~0.0165 ms, p95 ~0.0680
ms; all runs are far below the assumed target, but no acceptance decision has
been recorded.)

## Supported command matrix

Derived from the CLI registry in `src/commands.ts` and the versioned npm
command catalog in `src/npm-exec.ts` (`NPM_COMMAND_CATALOG`, catalog version
2). This is an explicit, partial catalog; no universal npm-command coverage is
claimed or implied.

Status labels: `available` = implemented and locally verified; `planned` /
`unsupported` = no side effects, exits with code 4 (user action / unresolved);
`unsupported` additionally means the command shape is explicitly excluded from
the managed execution allowlist.

Exit codes: 0 success, 1 operational failure, 2 usage/config error, 3 policy
block, 4 user action/unresolved.

### CLI commands (`npm-passkey <command>`)

Every command below is `available` at its local/recording boundary only; the
public CLI performs no real remote write. `planned`/`unsupported` shapes have
no side effects and exit 4. Exact inputs/effects/confirmations are in `npm run
cli -- --help`.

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
| `package access` | unsupported | declared for coverage only; exit 4 |
| `package owner` | unsupported | declared for coverage only; exit 4 |
| `package deprecate` | unsupported | declared for coverage only; exit 4 |
| `package dist-tag` | unsupported | declared for coverage only; exit 4 |
| `package unpublish` | unsupported | destructive and declared for coverage only; exit 4 |
| `profile get` | unsupported | declared for coverage only; exit 4 |
| `profile set` | unsupported | declared for coverage only; exit 4 |
| `2fa enable` | unsupported | declared for coverage only; exit 4 |
| `owner ls` | unsupported | declared for coverage only; exit 4 |
| `team create` | unsupported | declared for coverage only; exit 4 |
| `org members ls` | unsupported | declared for coverage only; exit 4 |
| `view dist-tags` | unsupported | beyond supported view-version shape; exit 4 |

Legacy hidden aliases (`verify <runId>`, bare `inspect`/`approve`/`reject`/
`list`/`revoke`) still route to their canonical `available` commands but stay
out of help. They are omitted from this table intentionally.

### Managed npm execution catalog (`exec --` allowlist, catalog v2)

`supported` below means the exact argument shape is allowlisted for the managed
execution boundary and contract-tested against an injected process runner. No
real npm session, registry call, or authenticated challenge has been executed;
that evidence is PENDING (see [Experimental gates](#experimental-gates)).

| npm command | Family | Status | Auth | Risk class |
| --- | --- | --- | --- | --- |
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

Catalog entries carry upstream source references to the npm 11.19.1 CLI
documentation (`https://docs.npmjs.com/cli/v11/commands/...`). Supported
entries are contract-tested. Unsupported entries cannot execute automatically:
the managed boundary rejects them, and the only way to run such a shape is the
manual-only pass-through with a valid exact per-action confirmation (which is
an explicitly user-confirmed decision, not an automated path).

## Threat model summary

The implemented boundaries (all locally verified by the security and contract
suites; none of them has met a real attacker or real service yet):

- **Fail-closed challenge routing.** Unknown challenge kinds fail closed with a
  policy block (exit 3); no manual fallback and no provider selection is
  attempted. Disabled broker automation never falls back to another provider.
- **Secret channel isolation.** Secret-bearing argv values and environment
  variable names/values are rejected before any child process is created
  (exit 3). Child environments are restricted to a fixed allowlist; npm global
  config access is disabled and config mutation forbidden for managed child
  processes. Output lines are redacted before they reach the CLI surface. The
  KeePassXC adapter accepts unlock input only via an injected, masked secure
  prompt; secrets never reach argv, child environment, stdin, logs, or state.
- **Frozen tarball digest authorization.** Preflight builds an immutable
  candidate tarball and evidence; the publish path requires an approved digest
  matching that candidate. Post-write read-back verification turns an
  unavailable read-back into `UNKNOWN_OUTCOME` and a confirmed digest mismatch
  into `POSTCONDITION_MISMATCH` with no automatic retry, rollback, or
  republish.
- **Stage/Direct disabled absent proof.** The first Stage write is blocked
  unless placeholder behavior and byte-identity (no-repack) behavior are proven
  from current official evidence; Stage and Direct publish paths stay disabled
  until separately authorized real runs provide that evidence.
- **Trust conflict stop and stage-only mutation.** Trust discovery and mutation
  are conservative: conflicts stop the workflow, mutation is restricted to the
  Stage path, and destructive Trust actions require explicit user confirmation.
- **OIDC least privilege.** Generated GitHub Actions workflow templates are
  statically checked for least-privilege permissions (parse-strict,
  multi-block aware); real OIDC publish evidence is a separate pending gate.
- **Read-only status edge.** `status`/`verify` are read-only over persisted
  local state; without a connected verification gate the real gate is reported
  PENDING, and success is never stubbed.
- **Explicit command catalog.** Unlisted or unsupported npm command shapes are
  rejected automatically by the managed boundary; unsupported catalogued
  entries cannot execute automatically. The only path to executing them is the
  explicitly confirmed manual-only pass-through, which requires an exact
  per-action confirmation (action, package, account, registry, effect,
  destructiveness) and performs no broker or provider automation.

## Experimental gates

Each gate below is implemented and contract-tested locally, but its real
outcome is PENDING a user-authorized manual run. None of these is a pass, and
none may be inferred from mocks or contract tests:

| Gate | Local state | Real-service status |
| --- | --- | --- |
| Passkey (headless WebAuthn bridge) | experimental bridge contracts green | PENDING: real npm WebAuthn challenge with sanitized evidence (Origin, RP ID, challenge freshness, credential identity, cleanup) |
| Stage publish | Stage-first workflow + read-back digest gates contract-tested | PENDING: placeholder evidence, no-repack contract, and real Stage write with observed Registry read-back |
| Direct publish | path exists behind Stage; disabled absent proof | PENDING: separate direct-publish authorization and real run |
| Trust (Trusted Publisher) | conservative discovery + stage-only mutation contract-tested | PENDING: real Trust discovery and mutation against npm; first-success deadline recorded only if verified |
| OIDC publish | least-privilege workflow templates + static checks green | PENDING: user-authorized GitHub-hosted real OIDC Stage publish verifying its Registry postcondition |

## Safe-test procedure

Real-service testing must never touch production accounts or packages:

1. Use a disposable npm test account and a disposable test package; never a
   production account, package, or registry scope.
2. Use an isolated KeePassXC test database and test entry if (and only if) a
   user-authorized KeePassXC gate is being exercised.
3. Stay offline by default: run only `doctor`, `config validate`, `status`,
   `status <runId>`, `verify --batch <id>`, and the test suite. These never
   perform network probes or writes.
4. A real npm challenge, Stage write, Trust mutation, or OIDC publish runs only
   after an explicit, separately authorized manual decision, with sanitized
   evidence recorded and compared against the documented postconditions.
5. On `UNKNOWN_OUTCOME` or `POSTCONDITION_MISMATCH`: stop, record evidence,
   reconcile manually. Never retry an unknown outcome blindly; the workflow
   performs no automatic retry, rollback, or republish.

## Phase gates

The seven-phase delivery checklist — entry conditions, exit evidence pointers
(real commits and test suites), and downstream failure behavior — is in
[docs/phase-gates.md](docs/phase-gates.md).

## Public file allowlist

The explicit allowlist is in `docs/public-file-allowlist.txt`. Local agent
rules, prompts, implementation source HTML, `.agents/`, machine-specific files,
personal data, and secrets are excluded.

## Source notices

Hand-written source files must carry `SPDX-License-Identifier: GPL-3.0-or-later`.
See `docs/source-notice-template.txt` for the required header.

## Contributing

1. Set up with `npm ci` (see [Setup](#setup)).
2. Before submitting changes, run the full local gate; every command must exit 0:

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

3. Every new hand-written source file carries the SPDX header above.
4. Do not add files outside the public allowlist (`docs/public-file-allowlist.txt`);
   do not commit secrets, personal data, or machine-specific paths.
5. Documentation truth rule: never present mock, contract, or local evidence as
   real npm/Passkey/Registry/KeePassXC/OIDC evidence. Unavailable real gates are
   listed as PENDING, never as passed.
6. Commit messages follow Conventional Commits with an `[AI]` trailer on
   agent-authored changes.

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
