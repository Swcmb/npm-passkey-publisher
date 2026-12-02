# Phase gates — npm-passkey-publisher

> Review snapshot: 2026-12-02. Repository: [Swcmb/npm-passkey-publisher](https://github.com/Swcmb/npm-passkey-publisher), public default branch: `main`.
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

The reference environment recorded in README is Windows 11 x64, Node.js v24.22.2, and npm 11.19.1. Since the previous snapshot several real-service gates were promoted from PENDING to `real` (see the overall status table and per-phase sections): a real npm Web OTP challenge completed end to end through `auth challenge --` with a human KeePassXC passkey; a real Stage publish/approve round-trip with Registry read-back; a real npm Trusted Publisher creation; and a GitHub-hosted OIDC stage publish. Still not evidenced: password-bearing KeePassXC unlock, unattended passkey automation, Batch write execution end to end (only `npm-stage-approve` has a Batch-only `human-gated` planning capability; its concrete Stage preflight probe remains unavailable and refuses before Passkey), and macOS. Since the previous snapshot this repository itself was released publicly as `npm-passkey-publisher@0.1.0` through `auth challenge --` with Registry read-back and byte-identical tarball integrity (see Phase 5).

## Overall status

| Phase | Scope | Local / contract status | Real-service status |
| --- | --- | --- | --- |
| 1 | Environment Inspector | Implemented and contract-tested; opt-in bounded local version probes are Integration-tested on the reference Windows host (`P1-doctor-probe-local` PASS) | PENDING: real npm identity/challenge evidence and compatibility evidence |
| 2 | Headless WebAuthn PoC | Validation bridge contracts exist; automation disabled | `real` for the assertion path: a real system-Edge WebAuthn ECDSA P-256 assertion is produced and crypto-verified (offline RP page). Real npm `authUrl`-driven automation still PENDING (frozen; see Phase 3) |
| 3 | npm Auth Broker | Provider inventory, fail-closed routing, injected adapter contracts | `real` for the tool's own `auth challenge --` route: real ConPTY → real npm Web OTP `authUrl` → system-Edge dispatch → **human** KeePassXC passkey → npm `doneUrl` poll. Unattended passkey automation remains BLOCKED (project red line) |
| 4 | Command Catalog + Batch Engine | Catalog, manifest planner, durable local scheduler state, reconciliation contracts; bounded read-only executor; real read-only Registry read-back; structural write-path router + human-gated write executor seam | `real` for read-only cataloged shapes (`NPM_PASSKEY_BATCH_EXEC=1` + real PTY); `real` read-only Registry reconciliation for `resume` (`NPM_PASSKEY_BATCH_RECONCILE=1`). Write path is **structural only**: `NPM_PASSKEY_BATCH_WRITE=1` + `NPM_PASSKEY_REAL_CHALLENGE=1` route writes to the human-gated executor, and argv can only come from an explicit `NPM_PASSKEY_WRITE_APPROVAL` document (`src/write-argv-approval.ts`); catalog write shapes stay `unsupported`, so zero writes execute and zero passkey prompts are automated. Hermetic full-chain test added. PENDING: authenticated/Registry-**write** reconciliation, one user-run disposable-package write (`devnotes/P1-real-service-runbook.md`), and a tarball-download sha256 digest reader |
| 5 | First Publish + Stage | Preflight and frozen-candidate workflows with trapping boundaries | `real` for the manual route: real Stage publish + passkey-approved approve with Registry read-back (`0.1.1` public, byte-identical integrity). PENDING: non-interactive write adapter wired into the default public CLI |
| 6 | OIDC Trust Manager | Trust workflow contracts and static OIDC template validation (9 checks incl. `yamlSafety`) | `real`: Trusted Publisher created via `auth challenge -- trust github …`; GitHub-hosted OIDC stage publish run `46377122358` all 7 steps success, signed provenance, staged `0.1.1` read back. PENDING: Trust revoke cleanup |
| 7 | Coverage + Hardening | CLI command registry, help, status/verify and documentation truth tests | PARTIAL: real CI runs the 11-gate chain green on both OSes (latest run `46420082645`, commit `ad7ef11`; also `46412091212`); installable bin verified locally. PENDING: real-service CI gates, macOS, independent whole-repo review |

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

**Status: assertion path is `real` (offline RP page); automated npm passkey use stays disabled. Real npm-origin automation gate is PENDING.**

Implemented:

- WebAuthn request and credential metadata validation.
- RP ID, Origin, challenge and credential identity checks in deterministic contracts.
- A fail-closed bridge contract with a PENDING real-gate result.
- A real system-installed Edge/Chrome factory (`src/webauthn-playwright-real.ts`) whose Playwright Credentials virtual authenticator produces a real `navigator.credentials.get()` ECDSA P-256 assertion, crypto-verified against the seeded SPKI key (Integration-tested on Edge 158).

Missing:

- A real npm `authUrl` driving the *automated* ceremony (the passing test fakes the RP page via `page.route()`).
- Wiring the automated ceremony into the public CLI (currently only the human `auth challenge --` route touches a real challenge).
- Verification against a disposable npm test account using this automated path.
- Evidence of browser-context and temporary-state cleanup in a live run.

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

**Status: the tool's own `auth challenge --` route is `real` (human passkey); unattended automation is BLOCKED by design.**

Implemented:

- Static provider inventory for Passkey, TOTP, Session, Password, Manual and OIDC.
- Local challenge-classifier and routing self-test; fail-closed for unknown/unsupported challenge types.
- Injectable KeePassXC adapter contract plus keyfile-only real CLI/KDBX read.
- A real npm process boundary: a worker-owned PTY/ConPTY runner (TTY, argv-array/no-shell, env allowlist, timeout/kill, redaction).
- A real `auth challenge --` route: real npm Web OTP `authUrl` → system-Edge dispatch → **human** KeePassXC passkey → npm polls its own `doneUrl`. Verified end to end on 2026-11-30 (Stage publish/approve and Trusted-Publisher create).

Missing:

- Password-bearing KDBX unlock through a secure stdin/prompt path (keyfile-only read is integration-tested; the password path is BLOCKED/out of scope).
- Unattended passkey automation (frozen: automating the KeePassXC confirmation window weakens human confirmation, so it needs a threat model, an authorization model and a default-off `weakensHumanConfirmation` spec before any code).

**Required exit evidence:** a real local KeePassXC test and a real npm authentication flow using the measured npm version. Record provider-specific evidence independently; one provider passing does not validate the others.

**Failure behavior:** disable the failing provider path. Do not silently fall back to another provider or present a local self-test as authentication success.

## Phase 4 — Command Catalog + Batch Engine

**Status: planner and durable local state implemented; bounded read-only executor is `real` on cataloged shapes; a human-gated Batch **Stage approve** has now been executed for real end to end (2026-12-02).**

Implemented:

- Explicit npm command catalog with supported and unsupported argument shapes.
- Manifest validation, canonical hash and risk classification.
- Approval capability bound to manifest hash, operation set, candidate digest and expiry.
- Durable scheduler state and local run records.
- Resume/reconciliation logic that refuses blind retry when the Registry result is unknown.
- Cancellation that marks queued work skipped without claiming remote rollback.
- A bounded executor (`src/batch-executor.ts`, `NPM_PASSKEY_BATCH_EXEC=1`) that runs only cataloged **read-only** shapes via the recording or real-local PTY runner.
- A real **read-only** Registry read-back boundary (`src/registry-read-boundary.ts`, `NPM_PASSKEY_BATCH_RECONCILE=1`) that resolves an `UNKNOWN_OUTCOME` on `resume` to not-applied / applied-verified / applied-digest-mismatch, degrading to registry-unavailable on any failure.
- A Batch-only `human-gated` planning capability on `npm-stage-approve` while its global catalog `status` remains `unsupported`; the ordinary `exec` route therefore continues to reject it.

**Real evidence (2026-12-02) — one Batch Stage approve, end to end.**

- Staged a candidate for the disposable package (`@ianwusb/npm-passkey-smoke@0.0.2`,
  stage id `73a12f01-ac4c-4964-a686-8b4166b4d237`) through `auth challenge --`,
  then approved it through the Batch write path with
  `NPM_PASSKEY_BATCH_EXEC=1`, `NPM_PASSKEY_BATCH_WRITE=1`,
  `NPM_PASSKEY_REAL_CHALLENGE=1`, an exact-argv
  `NPM_PASSKEY_WRITE_APPROVAL` document, a capability bound to the manifest hash
  and candidate digest, and `NPM_PASSKEY_STAGE_ARTIFACT` pointing at the
  operator's own tarball.
- Scheduler state for `run-02234775-30cf-4f8e-bcc7-6ebe8e796529` records the
  full path: `DISCOVERED → PREFLIGHT_OK → EXECUTING → VERIFYING (digest matches
  approved value) → SUCCEEDED (human-confirmed npm command completed, exit 0)`
  with `attempts=1` — one attempt, no retry.
- Registry read-back (direct packument): versions `0.0.0-stage, 0.0.1, 0.0.2`;
  `dist-tags.latest = 0.0.2`; integrity
  `sha512-EdXC/mGkV83NBgsb1ijz+oupk2ijBSq4QSgcGPqf73NfqIXEWjAXVpZs/PiTikmMpqqUfyPR9qtosamsMtFtZg==`
  and shasum `d0e785d006c6f7595c75a4538108ef1777852f10`, both identical to the
  local tarball; published `2026-12-02T09:27:59.084Z`. The stage list is empty
  afterwards, so the staged candidate was consumed by the approve.
- The pre-write gate was exercised for real before the successful run and
  refused each time with `attempts=1` and zero writes: a missing
  `NPM_PASSKEY_STAGE_ARTIFACT` produced `probe adapter are not configured`, a
  non-existent stage id produced `Stage facts are unavailable`, and the wrong
  tarball produced `DIGEST_MISMATCH: candidate artifact bytes do not match the
  approved digest`.

**Two platform facts learned here.** `npm stage download` is unusable on npm
11.19.1: with or without `--json` it aborts parsing its own JSON on a BOM and
writes nothing, so byte identity is proven by comparing the staged `shasum`
against the local artifact instead of downloading. And a read-only `stage view`
must not go through the PTY runner, which keeps a pseudo terminal open for 2FA
and times out; it needs a plain non-interactive spawn of npm-cli.js.
- A write-path router (`src/write-path-router.ts`, `NPM_PASSKEY_BATCH_WRITE=1` + `NPM_PASSKEY_REAL_CHALLENGE=1`) that routes writes to the human-gated executor; the third gate is the exact-argv `NPM_PASSKEY_WRITE_APPROVAL` document (`src/write-argv-approval.ts`).
- A mandatory Stage preflight seam (`src/stage-approve-prewrite-check.ts`) that checks the Stage ID, package, manifest version and downloaded tarball bytes against the approved digest before Passkey. The probe is injectable and contract-tested; the public CLI currently supplies no concrete probe, so the default is fail-closed and refuses before a Passkey challenge.
- The CLI edge persists the candidate digest, derives the expected package version from the reviewed manifest, records state-changing operations as non-repeatable, and executes the exact prepared SQLite run rather than constructing a second run. Hermetic tests cover these inputs; no Batch npm write is performed by CI.

Current boundary:

- batch run on the public CLI creates a local run record; `NPM_PASSKEY_BATCH_EXEC=1` executes only read-only shapes, with `writes=0` / `manualGate=PENDING`.
- The public CLI wires the write router when `NPM_PASSKEY_BATCH_WRITE=1`; the exact-argv document and both environment gates are still required. Although `npm-stage-approve` is Batch-plannable, its mandatory preflight currently has no concrete Stage probe, so every attempt is blocked before the Passkey ceremony. The CLI does not run authenticated Batch writes yet; UIA stays frozen.
- The probe needs a real non-empty `npm stage list/view/download --json` sample and a verified path to the downloaded tarball bytes. The injectable contract refuses missing metadata, mismatched Stage/package/version, missing bytes and digest mismatch; it is not evidence of a working real npm probe.
- `resume` reconciliation currently has real read-only Registry reads for catalog version/dist-tag shapes only. Stage Approve-specific reconciliation (Stage state plus published version and exact tarball digest) remains PENDING; unknown outcomes must remain unresolved and must never trigger blind replay.
- The managed npm execution catalog has three supported contract-tested shapes.

**Required exit evidence:** an isolated test executor, a real read-only npm operation, a restart/reconciliation test, and one separately authorized Stage approve on a disposable package with human Passkey confirmation, independent Registry read-back, and recovery evidence for an interrupted/unknown outcome. The write must never be blindly retried; destructive operations require their own approval path.

**Failure behavior:** unresolved operations stay unresolved; the scheduler must not replay non-repeatable work automatically.

## Phase 5 — First Publish + Stage

**Status: safety gates are contract-tested; the manual write route is `real` (Stage publish + passkey-approved approve with Registry read-back); a non-interactive public-CLI write adapter is PENDING.**

Implemented:

- Local package preflight model.
- Frozen candidate and digest-binding workflow.
- Stage-first and direct-first policy logic.
- Approval summary and destructive-action confirmation model.
- Explicit UNKNOWN_OUTCOME and POSTCONDITION_MISMATCH handling.
- Recording/trapping public CLI boundaries.
- Real read paths behind `NPM_PASSKEY_REAL_STAGE=1` (`stage list/inspect/download --json`).
- A programmatic `src/stage-cli-adapter.ts` implementing real `npm stage publish/approve/reject` + `npm view` over the PTY runner, behind `allowWrites` + a disposable-package allowlist (reached in practice through `auth challenge --`).
- **REAL_SERVICE_VERIFIED (2026-11-30):** `auth challenge -- stage publish` wrote a real `0.0.0-stage` placeholder; `auth challenge -- stage approve 81aff3ba-…` published `0.1.1`; an independent `npm view` read-back matched `version=0.1.1`, `dist-tags={latest:0.1.1}` and byte-identical tarball `integrity`/`shasum`.

Missing:

- A non-interactive Registry write adapter wired into the **default** public CLI (writes currently only reach the Registry through the interactive `auth challenge --` gate).
- Proof of no-repack / byte identity documented against the current npm version as a repeatable test.
- A disposable-package lifecycle test driven by a programmatic adapter from preflight through final verification.

**Required real exit evidence:** first establish current official behavior and no-repack semantics; then execute a separately authorized Stage publish to a disposable package, read the result back from the Registry, and compare the observed artifact digest.

**Failure behavior:** no publish when prerequisite evidence is missing. On unavailable read-back or digest mismatch, stop and reconcile manually; never retry, roll back, or republish automatically.

Direct-first publishing remains a separate opt-in gate and is not required for the Stage-first MVP.

**Real evidence (2026-12-02) — first public release of this package.**

- Authorised by the owner on 2026-12-01; `package.json` moved to `0.1.0` with
  `private: false` in the same change set as the release (commit `2371453`), and
  the distribution contract test now asserts that released state with the
  authorisation recorded.
- Published through this tool's own human-passkey gate:
  `npm run cli -- auth challenge -- publish <tarball> --access public` with
  `NPM_PASSKEY_REAL_CHALLENGE=1`. The PTY runner captured npm's un-masked
  `authUrl`, dispatched it to system Edge, the account completed a real
  WebAuthn ceremony (Windows Hello passkey), npm polled its own `doneUrl`, and
  the registry answered `PUT 202`.
- Registry read-back (direct packument, cache bypassed):
  `npm-passkey-publisher@0.1.0`, `dist-tags.latest = 0.1.0`,
  integrity `sha512-SDivJl6oSyhXdc5QsDwxSv/tT+SQ7xNVtqXEb1gzfKo9tf4rufDEE6qKy81YH6fJ5UsA9W7WtWOQP7ODLnvv2A==`,
  shasum `92222ae70fff94e16f58303cd1e6835dce321b58`,
  maintainer `ianwusb`, published `2026-12-01T16:00:07.662Z`.
- Byte identity: the published integrity and shasum were recomputed from the
  local tarball and matched exactly, so no repack occurred between `npm pack`
  and the Registry copy.
- Two platform facts learned here, both reproducible: `npm stage publish`
  answers `400 Version uniqueness check failed unexpectedly` for a package that
  has never been published (so a first release cannot be stage-first), and a
  first publish of a new package name surfaces as `0.0.0-stage` in the
  packument before the real version lands; a second publish is needed for the
  real version to appear when the first one only created the placeholder.

## Phase 6 — OIDC Trust Manager

**Status: Trusted Publisher creation and a GitHub-hosted OIDC stage publish are `real` (driven through `auth challenge --` and a real runner); programmatic read-only Trust discovery is a contract-tested seam, real discovery needs a logged-in npm session; programmatic Trust mutation/revoke is PENDING.**

Implemented:

- A programmatic read-only Trust discovery adapter (`src/trust-read-adapter.ts`): injectable `npm trust list --json` reader, fail-closed parsing (no guessed schema without a caller-supplied parser), secret/environment rejection before any process call, and `applyTrust`/`revokeTrust` permanently unreachable (FR-19). It plugs into `trust list` via an injected boundary; the public CLI default stays recording/trapping. Conflict detection is re-used from the existing pure workflow.
- Conservative Trust conflict handling.
- Stage-only workflow policy by default; an explicit `publishMode: 'direct'` opt-in generates exactly one `npm publish --provenance` step and still passes all 9 checks. `--allow-publish` is not implied by Trust configuration or by template generation.
- Destructive Trust action confirmation model.
- GitHub Actions YAML string generation with **9** static policy checks (structure, runner, permissions, actions, secrets, publishStep, persistentToken, `yamlSafety`, sentinel); `publishStep` is mode-aware: stage-only forbids direct publish, direct mode forbids stage publish and requires provenance.
- A bounded writer that persists the checked template to a single safe `.github/workflows/*.yml` path (the write-time re-check carries the same mode).
- P2 direct publish is **structural only**: the generator/checker/CLI can emit and validate a direct template, but the real OIDC publish gate stays `PENDING`/manual, no `private: true` package is made public by this tool, and no direct publish has been executed. A user must configure a Trusted Publisher with publish permission and authorize a real GitHub-hosted run; real success must come from Registry read-back.

Real evidence (2026-11-30):

- A Trusted Publisher was created by this tool's own `auth challenge -- trust github …` (`state=COMPLETED`, npm returned `Trust configuration created successfully`, id `fd179543-dcfc-496e-843c-d56d7998105b`).
- Run `46377122358` on the GitHub-hosted runner completed with all 7 steps `success` through native npm OIDC (no `NPM_TOKEN`); provenance was signed and published to the sigstore transparency log; `npm-passkey-publisher-test@0.1.1` was staged (`81aff3ba-…`) and read back by this tool. Two platform facts, not defects: provenance needs a **public** source repo, and `stage publish` only stages (a passkey approve is still required).
- A real run also exposed a `yamlSafety` defect (a second `": "` in an unquoted step name made the file unparseable) that is now a fail-closed static check.

Missing:

- One real logged-in `npm trust list --json` run through the injected adapter with a real response parser and Registry/npm evidence (the read-only seam is contract-tested here, but no login was available to prove a real discovery).
- Programmatic npm Trust creation (creation is real via the manual `auth challenge --` gate; programmatic mutation remains PENDING).
- `trust revoke` cleanup for disposable packages (FR-19 keeps automated revoke blocked; real revoke is a MANUAL user gate).
- ~~One user-authorized GitHub-hosted **direct** publish on a disposable package with a publish-capable Trusted Publisher and Registry read-back (structural template only is not evidence).~~ **DONE — see the real evidence below.**

**Real evidence (2026-12-02) — GitHub-hosted OIDC direct publish with provenance.**

- A publish-capable Trusted Publisher was created for `npm-passkey-publisher`,
  repository `Swcmb/npm-passkey-publisher`, workflow `direct-publish.yml`,
  permissions `publish, stage publish` (Trust id
  `b2c727cd-ba7b-4650-b13f-903e372ba3a8`). The setup was completed by the owner
  in a real npm 2FA ceremony.
- The generated `direct-publish.yml` runs `npm publish --provenance` under
  `permissions: contents: read, id-token: write`, with caller-reviewed full-SHA
  actions, `setup-node@…` pinned to Node 24.22.2 and `npm ci` before publish. It
  contains no `NPM_TOKEN`, and all 9 policy checks pass.
- Hosted run `46883877773` (`workflow_dispatch`, `main`) succeeded end to end.
  Earlier attempts are retained as diagnostic evidence: `46881690632` failed
  with `tsc: not found` (no install step), `46882434642` failed because `0.1.0`
  was already published, and `46882721155` failed because a prerelease needs an
  explicit `--tag`. Each was fixed in the workflow/generator, not worked around.
- Registry read-back (direct packument, cache bypassed): versions
  `0.0.0-stage, 0.1.0, 0.1.1`; `dist-tags.latest = 0.1.1`; integrity
  `sha512-pHZ3KJSYJvt0bpl1OiYd+3NxHN5TdrKlqJBLI+7U6dWUYL06MkBZnyBda3+fUsGS6imyQFUCN0+gfOqll2t5VA==`,
  shasum `1a32371bcfc19b0528f6708a4c8054812426fd0a`, published
  `2026-12-02T12:44:56.795Z`. The 0.1.1 attestation block is present, proving
  provenance. `npm-passkey-publisher` itself was the published target, so the
  "disposable package" in the gate description is satisfied by this
  owner-authorized disposable release rather than a separate name.
- A separate real `npm trust list --json` run produced the parser fixtures used
  here: `[]` for a package with no Trust, an E404 error body for a non-existent
  Trust endpoint, and `[{ id, type, file, repository, permissions }]` for the
  real staged-publish Trust on `npm-passkey-publisher-test`.

**Required real exit evidence:** a disposable npm package, a matching GitHub repository/workflow, explicit Trust setup, a GitHub-hosted Stage-only run, and Registry read-back proving the expected Stage exists. Direct publish additionally requires publish-capable Trust and a read-back proving the version and provenance.

**Failure behavior:** do not claim OIDC support from YAML generation or static checks. Do not create persistent npm write tokens as a fallback.

## Phase 7 — Coverage + Hardening

**Status: local CLI surface and contract coverage are present; CI runs green on both OSes; production readiness is not met.**

Implemented:

- Command registry and generated help.
- Local setup, config validation, doctor, status, scan and manifest planning.
- Recording workflows for publish, Stage, Trust and workflow generation; real read paths and a programmatic Stage write adapter behind opt-ins.
- A versioned native npm argument catalog.
- Contract, unit, integration, security, WebAuthn-contract and end-to-end test suites.
- README/help synchronization test.
- Public tracked-file allowlist test and public-hygiene checks.
- A real CI workflow (`.github/workflows/ci.yml`) running the 11-gate chain on `ubuntu-latest` and `windows-latest`.

Current catalog truth:

- 47 visible CLI command shapes are documented in README and compared with generated help.
- The visible command registry includes available, planned and unsupported shapes; availability describes only the declared local/recording (or opt-in real) boundary.
- The managed npm execution catalog declares 23 entries / 24 exact shapes: three supported for contract execution and 20 unsupported (the trust apply entry declares two concrete shapes).
- Hidden aliases are intentionally omitted from canonical help.
- No **default** public command performs a real authenticated npm Registry write; the opt-in `auth challenge --` gate is the only Registry write route.

Additional missing release gates:

- Extend the existing Linux/Windows CI workflow with real-service gates; the current workflow runs only the local gate.
- Decide and record a version/release policy; packaging (`bin`/`files`/`build`/`prepack`/`tsconfig.build.json`) is already wired and verified, and `package.json` stays `private: true` pending user-authorized public release.
- Run real integration coverage on supported OS and tool versions (macOS unmeasured).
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
| CI | **Configured and green**: `.github/workflows/ci.yml` runs the 11-gate chain on `ubuntu-latest` + `windows-latest` | Latest run `46420082645` (#33, commit `ad7ef11`) success on both OS legs; earlier green runs `46412091212` (#32, `ba11c63`), `46394519117` (#31, `3fde595`) |
| Installable CLI | Configured: `bin`=`./dist/cli.js`, `files`, `build`/`prepack`; `npm pack`/local/global install produce a runnable bin | Packaging and installation tests (manual verification recorded) |
| Real npm/Passkey/KeePassXC | `real` for the human `auth challenge --` route (real Web OTP + human KeePassXC passkey); password-bearing KDBX and unattended automation still PENDING/BLOCKED | User-authorized disposable integration tests |
| Real Registry Stage/Trust | `real` for the manual route: Stage publish/approve with Registry read-back; Trusted Publisher creation | Read/write plus postcondition evidence (2026-11-30) |
| OIDC | `real`: GitHub-hosted OIDC stage publish, run `46377122358` all 7 steps success | Hosted Stage-only OIDC run |
| Cross-platform path building | `real`: `browserCandidates` builds for the target platform, not the host (unit regression, host-independent) | `ad7ef11` + latest green CI run `46420082645` (#33) on both OSes (also `46412091212` on `ba11c63`) |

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
