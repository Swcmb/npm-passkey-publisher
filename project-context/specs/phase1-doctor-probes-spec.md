# Specification — Phase 1 Doctor real environment probes

Status: Draft for independent review (round 3)
Date: 2026-11-29
Branch precondition: stacked from `ci-baseline` @ `faffa59` (NOT `main`, NOT PR #17 head).
Authoritative task source: `docs/roadmap.md` Phase 1 (lines 17-24) and
`project-context/specs/production-implementation-spec.md` §6.1 (lines 76-82),
§7.1 (lines 141-156).

> Round 1 review: FAIL — 5 High + 4 Medium + 3 Low.
> Round 2 review: FAIL — 2 residual High (N1 networkPolicy channel, N2 comspec-as-npm-path)
> + 3 Medium + 2 Low. All resolved in this revision; see §9.

## 1. Problem and scope

Today `src/doctor.ts` is a pure aggregator: it receives all `DoctorProbeResult`
values from the caller via `createLocalDoctorInputs()` (`src/doctor-edge.ts:36-52`),
which only parses environment variables and `process.version`/`process.execPath`.
No executable is run, no filesystem is checked, no clock is sampled, no network
request is made. `docs/feature-status.md:21` and `docs/architecture.md:23` state
this honestly.

Phase 1 requires bounded, opt-in real probes for executable paths, versions,
installed components, and evidence provenance — without changing the default
CLI behaviour and without upgrading any contract result into a real-service
claim.

### 1.1 In scope

- `src/doctor.ts`: extend `DoctorProbeInputs` with two optional non-component
  fields (`probeMode`, `networkProbe`); extend `DoctorComponentState` /
  `sanitizeProbeResult` / `renderDoctorSnapshot` to carry and render structured
  evidence; derive `networkPolicy` from those fields instead of a hardcoded string.
- A new production module `src/doctor-probes.ts` holding all real-probe logic
  behind injectable seams.
- An opt-in path that overlays real probe results on top of the existing offline
  inputs, preserving all 12 components and 6 status values.
- Structured evidence (`source`, `observedAt`, `status`) attached to each probe
  result, redacted and rendered without leaking secrets.
- Fail-closed behaviour: per-command timeout, non-zero exit, missing executable,
  invalid output, and secret detection all produce `probeFailed: true` (where
  applicable) and never a `READY` upgrade.
- Contract / unit / security / integration tests with an explicit, hermetic
  default.
- Documentation truth updates: `docs/feature-status.md`,
  `docs/phase-gates.md`, `docs/architecture.md`, README, `src/commands.ts`
  effects text, and `docs/public-file-allowlist.txt`.

### 1.2 Explicitly out of scope

- Any external write: npm publish/stage/trust/OIDC/login/logout, config mutation,
  KeePassXC database unlock or credential read, file writes, browser launch or
  download.
- Real Registry identity or availability calls. The opt-in network switch
  produces a `BLOCKED_BY_POLICY` result with a fixed reason and performs zero
  network calls.
- Auto-deriving `UNSUPPORTED` from version thresholds. The supported-version
  policy is still undecided (`docs/roadmap.md:11`); the six status values keep
  their current semantics and are produced only as specified in §4.
- Changing `Config` schema, CLI flags, or `routeCommand(['doctor','extra'])`
  behaviour. Opt-in is via environment variables only.
- Turning `manualWindowsGate` into a passed value, or promoting the offline
  headless WebAuthn assertion (`test/integration/webauthn-playwright-real.*`)
  into a real npm challenge claim.

## 2. Hard constraints inherited from the repository

1. **Default CLI is offline.** `runCli(['doctor'])` must continue to spawn zero
   processes, fetch zero URLs and perform zero writes. The static contract at
   `test/contract/cli-help.test.ts:365-374` forbids the literal strings `spawn(`,
   `execFile(`, `browser.open(` and `fetch(` in `src/cli.ts`, `src/commands.ts`
   and `src/doctor-edge.ts`. Therefore **no real-probe implementation may live in
   those three files**; it lives in `src/doctor-probes.ts` and is reached only
   through an injected dependency from the composition root. (`execFileSync` does
   not contain the forbidden substring `execFile(`.)
2. **No label promotion.** `project-context/specs/production-implementation-spec.md:5,26`:
   a contract pass, fake, or recording boundary can never be reported as
   real-service verified. In particular a shell path must never be reported as
   the npm executable's path.
3. **Secret hygiene.** `src/redact.ts` patterns, `src/config.ts` secret-key/value
   rejection, and the child-process environment allowlist in `src/npm-exec.ts`
   (`NPM_CHILD_ENV_ALLOWLIST`, 15 names) must be reused. Never pass `process.env`
   wholesale to a probe child; never echo raw stderr, exception text, token,
   password, private key, assertion or credential value.
4. **Test-only helper is not production code.** `test/integration/system-browser.ts`
   is a test helper. It may be used as a semantic reference, but it must not be
   imported from `src/`. Any browser detection needed in production is
   implemented in `src/doctor-probes.ts` with the same fail-closed existence-only
   policy and injection points.
5. **Public-file hygiene.** Every new tracked file must be registered in
   `docs/public-file-allowlist.txt` (`test/unit/public-file-allowlist.test.ts:30-43`),
   and this specification file itself must be added. Docs matrices must stay
   synchronized (`test/contract/docs-truth.test.ts`).
6. **No external writes without authorization.** Real-service verification of
   npm identity / Registry remains blocked until the user explicitly authorizes
   it and supplies isolated resources.

## 3. Opt-in contract

Two independent environment switches, both fail closed:

| Variable | Value | Effect |
|---|---|---|
| `NPM_PASSKEY_DOCTOR_PROBE_MODE` | `local` | Enable bounded local process probes. Any other value, including unset and empty, means `offline`. |
| `NPM_PASSKEY_DOCTOR_NETWORK_PROBE` | `1` | Request Registry identity probe. It **never performs a network call**; it overrides the `npmWhoami` component with `BLOCKED_BY_POLICY` and fixed reason `network-probe-not-implemented`. Any other value, including unset, leaves the component at its offline value. |

Precedence and invariants:

- Offline is the default. No switch → exactly the current behaviour and current
  outputs (`manual-windows-gate: PENDING`, `timeout=not-applicable; remote-state=unknown; network probes disabled in offline/local mode`).
- `NPM_PASSKEY_DOCTOR_NETWORK_PROBE=1` does **not** imply local probes. It only
  overrides `npmWhoami` with the policy block described above; local probes still
  require `PROBE_MODE=local`. Both combinations (offline+network and local+network)
  are valid and each has an exact `networkPolicy` string in §4.6.
- An invalid `PROBE_MODE` value is treated as `offline` (fail closed), never as
  `local`, and must not echo the invalid value.
- The switches are non-secret and may be printed by name; their values are never
  included in evidence text.
- The combined state is carried into `DoctorProbeInputs` as `probeMode` and
  `networkProbe` (§4.1); `collectDoctorSnapshot` derives `networkPolicy` from
  those two fields only.
- No CLI flag is added; `routeCommand(['doctor','extra'])` still exits 2 with
  `UNEXPECTED ARGUMENT`.

## 4. Types and behaviour

### 4.1 Type ownership and exact shapes (avoids circular imports)

All shared types live in `src/doctor.ts` (the leaf module). `src/doctor-probes.ts`
imports them; `src/doctor.ts` never imports from `src/doctor-probes.ts`.

```ts
// src/doctor.ts — exact shapes, no readonly (matches current source)
export type ProbeEvidenceStatus = 'observed' | 'candidate' | 'unavailable';

export interface DoctorEvidence {
  source: string;       // fixed command label, no raw args with secrets
  observedAt: string;   // ISO 8601 from injected now(), or literal 'unavailable'
  status: ProbeEvidenceStatus;
}

export interface DoctorProbeResult {
  state: DoctorState;
  detail: string;
  nextStep?: string;
  evidence?: string;              // retained for status-edge.ts compatibility
  evidenceDetail?: DoctorEvidence;
  probeFailed?: boolean;
}

// Current source: interface DoctorComponentState extends DoctorProbeResult { name: DoctorComponentName }
export interface DoctorComponentState extends DoctorProbeResult {
  name: DoctorComponentName;
}

export type DoctorComponentName =
  | 'node' | 'npm' | 'registry' | 'npmLogin' | 'npmWhoami'
  | 'keepassCli' | 'keepassGui' | 'keepassDatabase'
  | 'browser' | 'git' | 'passkeyMetadata' | 'credentialChallenge';

export interface DoctorProbeInputs {
  node: DoctorProbeResult;
  npm: DoctorProbeResult;
  registry: DoctorProbeResult;
  npmLogin: DoctorProbeResult;
  npmWhoami: DoctorProbeResult;
  keepassCli: DoctorProbeResult;
  keepassGui: DoctorProbeResult;
  keepassDatabase: DoctorProbeResult;
  browser: DoctorProbeResult;
  git: DoctorProbeResult;
  passkeyMetadata: DoctorProbeResult;
  credentialChallenge: DoctorProbeResult;
  compatibilityRegistry?: CompatibilityEvidenceRow[];
  /** Non-component configuration channels; absent means offline, no network probe. */
  probeMode?: 'offline' | 'local';
  networkProbe?: boolean;
}
```

`src/doctor-probes.ts` exports:

```ts
export interface DoctorProbeDeps {
  readonly exec?: (command: string, args: readonly string[], timeoutMs: number) => string;
  readonly exists?: (candidatePath: string) => boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => Date;
  readonly platform?: NodeJS.Platform;
  readonly nodePath?: string;   // defaults to process.execPath, injectable
  readonly npmPath?: string;    // defaults to env['npm_execpath'] or 'npm'
}

export function createDoctorRealProbes(
  deps?: DoctorProbeDeps
): Partial<DoctorProbeInputs>;
```

- Defaults: `exec` uses `execFileSync` with `{ encoding:'utf8', timeout:5000,
  windowsHide:true }` and an **allowlisted env object only**; no shell, no stdin,
  raw error text discarded. `exists` defaults to `existsSync`; `env` to
  `process.env`; `now` to `() => new Date()`; `platform` to `process.platform`;
  `nodePath` to `process.execPath`; `npmPath` to `env['npm_execpath']` when it is
  a non-empty absolute path, otherwise `'npm'`. All injectable → host-independent
  unit tests running zero real processes.
- The returned partial is overlaid on `createLocalDoctorInputs()` results
  (`{ ...offline, ...real, probeMode, networkProbe }`). The 12 component names and
  6 status values are unchanged.

### 4.2 Local probe set (only when `PROBE_MODE=local`)

| Component | Probe | Success result | Failure result |
|---|---|---|---|
| `node` | `<nodePath> --version` | `READY`, `detail` = `path=<nodePath>; version=<first line>`, evidence `observed` | `NOT_CONFIGURED`, `probeFailed: true`, evidence `unavailable` |
| `npm` | win32: `<COMSPEC> /c npm --version`; otherwise: `npm --version` | same shape; `path=<npmPath>` (the real npm path from `npm_execpath`/injection, **never** the shell) | same shape |
| `keepassCli` | absolute path from `KEEPASSXC_CLI_PATH`; absent → skip, no probe; present → `exists()` then `--version` | same shape with absolute `path=` | absent → `NOT_CONFIGURED`, `probeFailed: false`; broken → `NOT_CONFIGURED`, `probeFailed: true` |
| `browser` | detect system Edge then Chrome by existence only; run `<absolute path> --version` | same shape with absolute `path=` | none → `NOT_CONFIGURED`, `probeFailed: false`, fixed reason `no-system-browser`; broken → `NOT_CONFIGURED`, `probeFailed: true` |
| `git` | `git --version` | same shape, `path=git` | same shape |

Rules:

- Only version checks. No `--help`, no database access, no GUI launch, no network.
- Both `path=` and `version=` are required in `detail` (authoritative source
  `production-implementation-spec.md:78`). Version output is trimmed to its first
  line and capped at 120 characters; the whole `detail` is passed through `redact()`.
- **`COMSPEC` is only the command carrier on win32, never the npm path.** If
  `npmPath === 'npm'` (unresolved command name, no absolute path available), the
  evidence status is `candidate` and the detail is `path=npm (command name only); version=<first line>`.
  It must never be rendered as an observed npm executable path. This explicitly
  records that the "npm path" sub-item of §6.1 is only partially satisfied in
  this task when no absolute path is available — it is not silently upgraded.
- `source` is a fixed enum-like label (`node`, `npm`, `keepassxc-cli`,
  `msedge`/`chrome`, `git`) plus the literal command name — never a raw path or
  user-controlled string.
- The remaining **seven** components (`registry`, `npmLogin`, `npmWhoami`,
  `keepassGui`, `keepassDatabase`, `passkeyMetadata`, `credentialChallenge`) keep
  their offline values, **except** `npmWhoami` when `NETWORK_PROBE=1` (§3).
- A passkey candidate never becomes `READY` (existing guard at `src/doctor.ts:164-185` stays).
- `PROBE_MODE=offline` returns `{}` and never calls `exec`, `exists`, or `now`.

### 4.3 Windows npm command form

On `platform === 'win32'` the command array is exactly
`[comspec, '/c', 'npm --version']`, where `comspec` comes from the **injected**
`env['COMSPEC']`, falling back to `'cmd.exe'`. Note the exact key `COMSPEC` —
this is the name present in `NPM_CHILD_ENV_ALLOWLIST` (`src/npm-exec.ts:134-150`);
there is no `ComSpec` key. On other platforms the array is `['npm','--version']`.
No `shell: true` is used in either case. The separately tracked `npmPath` (§4.2)
is reported as the npm path and is independent of `comspec`.

### 4.4 Browser detection and environment channel (production)

- Candidates, in order: Edge (`msedge.exe` / Microsoft Edge install roots on
  win32; `Microsoft Edge.app/Contents/MacOS/Microsoft Edge` on darwin;
  `microsoft-edge` / `microsoft-edge-stable` on linux), then Chrome (`chrome.exe`,
  `Google Chrome.app/Contents/MacOS/Google Chrome`, `google-chrome` /
  `google-chrome-stable`).
- Install roots are read from the injected `env` (`PROGRAMFILES`,
  `PROGRAMFILES(X86)`, `LOCALAPPDATA` on win32; `/Applications`, `/usr/bin`,
  `/usr/local/bin` on darwin; `/usr/bin`, `/usr/local/bin`, `/opt` on linux)
  plus `PATH` entries. These are used **only for `exists()` checks in the parent
  process**; they are not copied into the child environment. The child command is
  the resolved absolute path, so the child env needs only the existing allowlist.
  PATH splitting and path joining use the **target platform's** separators
  (`;`/`\` vs `:`/`/`), never the host's.
- Bundled Chromium must never be returned. There is no download, no `channel`
  selection, no Playwright dependency, and no browser launch.

### 4.5 Evidence chain in `src/doctor.ts` (required modifications)

Steps that must be changed together, otherwise `evidenceDetail` is lost:

1. `collectDoctorSnapshot()` derives `networkPolicy` **exclusively** from
   `inputs.probeMode` and `inputs.networkProbe` using the four exact strings in
   §4.6. `DoctorSnapshot` already has `networkPolicy: string` (`src/doctor.ts:67`);
   no new snapshot field is added.
2. `effectiveComponentStates()` passes the full `DoctorProbeResult` to
   `sanitizeProbeResult()`.
3. `sanitizeProbeResult()` copies `evidenceDetail` into `DoctorComponentState`,
   applying `redact()` to `source` and `detail`, and validating `observedAt` as
   an ISO timestamp. On invalid `observedAt`, it sets
   `status: 'unavailable'` and `observedAt: 'unavailable'` (both literal values),
   so rendering stays deterministic and assertable.
4. `renderDoctorSnapshot()` renders a `probes:` section for components whose
   `evidenceDetail` exists, using:
   `component=<name> state=<state> source=<source> observedAt=<ISO-or-unavailable> status=<status>`.
   It reads `component.name` from `DoctorComponentState` (unchanged).
5. **Offline mode renders no `probes:` section at all**, preserving byte-identical
   output for existing tests (`test/unit/doctor.test.ts:181-199`,
   `test/integration/doctor.integration.test.ts:108-115`). A test must assert the
   full output string, not just substrings.

Evidence labels: local version probes are **Integration-tested (real local host)**
when run on the reference host with `NPM_PASSKEY_REAL_DOCTOR_PROBES=1`; injected
unit/contract probes are **Contract-tested** only. Neither is `Real-service verified`.

### 4.6 networkPolicy, BLOCKED_BY_POLICY, and exit codes

`networkPolicy` has exactly four values, derived from (`probeMode`, `networkProbe`):

| probeMode | networkProbe | networkPolicy |
|---|---|---|
| absent / `offline` | false / absent | `timeout=not-applicable; remote-state=unknown; network probes disabled in offline/local mode` |
| absent / `offline` | `true` | `timeout=not-applicable; remote-state=unknown; network probes disabled (policy block: network-probe-not-implemented)` |
| `local` | false / absent | `timeout=5000ms; remote-state=unknown; network probes disabled` |
| `local` | `true` | `timeout=5000ms; remote-state=unknown; network probes disabled (policy block: network-probe-not-implemented)` |

- `NPM_PASSKEY_DOCTOR_NETWORK_PROBE=1` sets `networkProbe: true` and overrides
  only the `npmWhoami` component with `state: 'BLOCKED_BY_POLICY'`,
  `detail: 'network-probe-not-implemented; no registry identity request sent'`,
  `evidenceDetail.status: 'unavailable'`, `source: 'registry-identity-policy'`,
  ISO `observedAt`, and zero network/exec calls. This intentionally overrides the
  offline `npmWhoami` value; it raises `overallState` to `BLOCKED_BY_POLICY` and
  exit code 3 (`src/doctor.ts:187-196,231-238`). A dedicated test asserts exit 3
  for both offline+network and local+network combinations.
- Per-command timeout is 5000 ms, inherited from `src/keepass-real-cli.ts:7`.
  The authoritative wording in `docs/phase-gates.md:49` is: "The 5-second target
  remains an assumption until the maintainer accepts or revises it in a recorded
  decision." This spec does not promote it.
- Timeout, non-zero exit, empty output, or an injected `exec` throw yields
  `probeFailed: true`, state `NOT_CONFIGURED`, evidence status `unavailable`,
  and a fixed reason from a closed set. Raw exception text is never used.
  Timeout maps to `EXIT_CODES.operationalFailure = 1`; the existing contract test
  accepting only 0/3/4 for default `runCli(['doctor'])` is unaffected because the
  default path is offline.

### 4.7 Child environment

- Build `childEnv` by copying only names in `NPM_CHILD_ENV_ALLOWLIST`
  (`src/npm-exec.ts:134-150`, 15 names including `COMSPEC` and `LOCALAPPDATA`)
  from the injected `env`, after rejecting any key/value matching secret patterns.
  Never spread `process.env`.
- `PROGRAMFILES` / `PROGRAMFILES(X86)` and `npm_execpath` are read only in the
  parent for `exists()` checks and `npmPath` derivation (§4.2/§4.4) and are NOT
  copied into `childEnv`; therefore the allowlist is not extended and no new
  secret-bearing variable is introduced.

## 5. Composition root

- `src/doctor-edge.ts` gains `createDoctorInputs(options?: DoctorProbeDeps)`:
  it calls `createLocalDoctorInputs()` for the offline base, calls
  `createDoctorRealProbes(options)` only when `PROBE_MODE=local`, applies the
  `NETWORK_PROBE` override, sets `probeMode` and `networkProbe`, and returns the
  combined inputs. The existing `createLocalDoctorInputs()` signature and output
  stay intact.
- `src/cli.ts:119` (status) and `:166` (doctor) switch from `createLocalDoctorInputs()`
  to `createDoctorInputs()`. For the default/offline path the result is identical.
  Under `NETWORK_PROBE=1`, `createStatusOverviewInputs` reads the overridden
  `npmWhoami` (`src/status-edge.ts:78-87`) so `status` output gains a credential
  row `state=BLOCKED_BY_POLICY detail=network-probe-not-implemented...`;
  `runStatusOverview` degraded logic only counts credentials
  (`src/status-workflow.ts:518-522`), so overall state and exit code are unchanged.
  This connected effect is intentional and is asserted in §6.2.
- `src/cli.ts` and `src/commands.ts` only pass the injected inputs to
  `runDoctor()`. They must not import or call the probe module directly, and must
  not contain the forbidden literals from §2.1.
- No `Config` change and no CLI flag change.

## 6. Test plan (TDD, RED → GREEN)

### 6.1 RED first

- Add `test/unit/doctor-probes.test.ts` importing `createDoctorRealProbes` from
  `../../src/doctor-probes.js`; RED is `ERR_MODULE_NOT_FOUND`.
- Add `test/contract/doctor-probe-boundary.test.ts` asserting that no forbidden
  side-effect literal exists in the three protected files and that **offline
  `createDoctorInputs()`** calls neither injected `exec` nor `exists` (the
  assertion is made directly on the factory, not through the CLI).
- Add `test/security/doctor-probe-security.test.ts` asserting no secret in any
  rendered evidence, allowlisted env only, and timeout → `probeFailed: true`.

### 6.2 GREEN cases (all host-independent via injected deps)

- Unset / empty / invalid `PROBE_MODE` → `{}`, zero `exec`/`exists`/`now` calls.
- `PROBE_MODE=local` with all five commands succeeding → five `READY` results,
  each with `detail` containing both `path=` and `version=`, evidence `source`,
  ISO `observedAt`, status `observed` (or `candidate` for unresolved npm path),
  and redacted detail; rendered output contains the `probes:` section with those
  fields.
- npm path honesty: with `npm_execpath` absent, npm detail is
  `path=npm (command name only); ...` with status `candidate`; comspec never appears
  as npm's `path=`. With an injected absolute `npmPath`, detail uses it.
- Failure matrix: non-zero exit, empty stdout, thrown exec, and timeout each →
  `NOT_CONFIGURED` + `probeFailed: true` + fixed reason, no raw text echoed.
- `keepassCli` absent → `NOT_CONFIGURED`, `probeFailed: false`, no exec.
- Browser: win32 Edge wins over Chrome; linux uses `microsoft-edge`; darwin uses
  `.app` bundle path; no bundled Chromium in any result; platform and PATH
  separators injected; install roots come from injected env but are not in childEnv.
- Windows npm uses `[COMSPEC, '/c', 'npm --version']` from injected env; non-win32
  uses `['npm','--version']`; childEnv contains only allowlisted names and no
  secret-pattern key/value.
- `NETWORK_PROBE=1` → `npmWhoami` becomes `BLOCKED_BY_POLICY`, fixed reason,
  `overallState=BLOCKED_BY_POLICY`, exit 3, zero exec/fetch — in both offline+network
  and local+network combinations. All four `networkPolicy` strings from §4.6 are
  asserted exactly.
- Status path: `createStatusOverviewInputs` with `NETWORK_PROBE=1` contains the
  `npmWhoami` BLOCKED credential row and keeps overall state/exit unchanged.
- `sanitizeProbeResult` preserves `evidenceDetail` through `collect → effective →
  render`; invalid `observedAt` yields status `unavailable` and literal
  `observedAt=unavailable` in rendered output.
- Passkey candidate never upgraded to `READY`; `manualWindowsGate` stays PENDING.
- Offline rendering is byte-identical to the current output and has no `probes:`
  section; local rendering shows `timeout=5000ms` and the probes section.

### 6.3 Integration gate (opt-in, default skip)

- `test/integration/doctor-probes.integration.test.ts` runs real local version
  probes only when `NPM_PASSKEY_REAL_DOCTOR_PROBES=1`; otherwise it reports
  `# NPM_PASSKEY_REAL_DOCTOR_PROBES` skip and exits 0. This mirrors the
  `NPM_PASSKEY_SKIP_REAL_BROWSER` hermetic pattern and keeps CI deterministic.
- On the reference Windows host with the switch set, record actual versions and
  mark evidence **Integration-tested (real local host)** — never `Real-service verified`.

### 6.4 Full gate, OCR, and Phase 1 evidence

- Rerun the full 11-gate chain after GREEN; record **actual** counts (no
  historical numbers are normative). A prior green CI run does not exempt this
  task from its own OCR gate.
- Open Code Review in Delegation Mode covers every newly added or modified file,
  including `.md`/`.txt` and `test/` files excluded by OCR defaults; write local
  evidence under `.superpowers/sdd/cce/` (gitignored).
- **Phase 1 exit evidence**: run the §6.3 opt-in integration test on the reference
  Windows host and record a machine-checkable object in the form required by
  `production-implementation-spec.md:141-156` (`gateId: P1-doctor-probe-local`,
  `status: PASS`, `evidenceSource`, `observedAt`, measured versions, timeout).
  If that object is not produced, Phase 1 remains **PENDING** regardless of
  contract/unit/contract-test success.
- `docs-truth.test.ts` does not compare effects text (`test/contract/docs-truth.test.ts:39-57`);
  effects-text synchronization is verified by OCR human review, not by an
  automated assertion in this task.

## 7. Completion criteria

- Default `doctor` behaviour and all existing tests remain green.
- `PROBE_MODE=local` performs only the bounded version probes in §4.2 with
  injected seams, 5s timeout, allowlisted env, redaction and structured evidence
  reaching the rendered output; npm path is never misrepresented by a shell path.
- Network probes fail closed with `BLOCKED_BY_POLICY` and are not implemented.
- Unit/contract/security tests are host-independent; the real integration test
  is opt-in and skipped in CI.
- Docs and allowlist are truthful; no contract result is described as real
  service evidence.
- Full 11-gate green + OCR PASS; Phase 1 local gate evidence recorded (or Phase 1
  explicitly left PENDING); commit, push and stacked PR based on `ci-baseline`
  recorded in `PLAN.md` and `.superpowers/sdd/progress.md`.

## 8. Open decisions resolved by this spec (no user prompting needed)

- Opt-in mechanism: environment variables, not CLI flags or config schema, to
  preserve `routeCommand`/help contracts and avoid docs-truth churn.
- Network probes: defined but not implemented; they produce `BLOCKED_BY_POLICY`
  on the `npmWhoami` component with a fixed reason.
- Version threshold for `UNSUPPORTED`: deferred; no auto-derivation.
- Timeout: 5000 ms inherited from the existing KeePassXC runner, explicitly not
  promoted to an accepted benchmark threshold.
- Browser detection: reimplemented in `src/` with the same policy as the tested
  helper; no import from `test/`, no Playwright, no bundled Chromium.
- Shared types: defined in `src/doctor.ts` (leaf) to avoid a circular import with
  `src/doctor-probes.ts`.
- npm path: reported from `npm_execpath`/injection; when unresolved, the evidence
  is `candidate` with `path=npm (command name only)` — never a shell path.

## 9. Review resolutions

### Round 1 (5 High / 4 Medium / 3 Low)
- **H1** allowlist facts: §4.3 uses exact `COMSPEC`; §4.4/§4.7 state install-root
  variables are parent-only and not copied to childEnv.
- **H2** BLOCKED_BY_POLICY carrier: §3/§4.6 specify `npmWhoami`, fixed detail/reason,
  exit 3, and override priority.
- **H3** evidenceDetail render chain: §4.1 moves shared types to `src/doctor.ts`;
  §4.5 enumerates the five required modifications.
- **H4** missing path: §4.2 requires `path=` + `version=`; `nodePath` injectable.
- **H5** networkPolicy channel: `probeMode` added; §4.6 derives networkPolicy.
- **M1** offline byte-identical: §4.5 forbids an empty `probes:` section offline.
- **M2** CLI injection: §5 names `src/cli.ts:119,166`; §6.1 asserts on the factory.
- **M3** Phase 1 real gate: §6.4 requires `P1-doctor-probe-local` evidence.
- **M4** docs-truth effects: §6.4 assigns effects sync to OCR human review.
- **L1** five→seven; **L2** accurate phase-gates:49 quote; **L3** no untracked-file citation.

### Round 2 (2 High / 3 Medium / 2 Low)
- **N1** networkPolicy channel: §4.1 adds `networkProbe`; §4.6 has four exact
  strings covering offline+network and local+network; §4.5 step 1 states the
  single derivation path; §3 states both combinations are valid.
- **N2** comspec-as-npm-path: §4.2 reports `npmPath` (from `npm_execpath`/injection)
  and explicitly uses `candidate` + `path=npm (command name only)` when unresolved;
  §2.2 forbids reporting a shell path as npm's path.
- **N3** status path: §5 describes the connected BLOCKED credential row and
  unchanged overall/exit; §6.2 asserts it.
- **N4** observedAt fallback: §4.5 step 3 fixes `status='unavailable'` and
  `observedAt='unavailable'`; §6.2 asserts the rendered literal.
- **N5** DoctorComponentState: §4.1 uses `extends DoctorProbeResult` with `name`,
  no `readonly`, matching source.
- **N6** `CompatibilityEvidenceRow[]` used instead of `CompatibilityRegistry`.
- **N7** all 12 component fields listed explicitly in §4.1.
