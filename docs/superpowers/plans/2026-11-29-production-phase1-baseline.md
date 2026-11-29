# Production Baseline (Phase 1 + CI + Catalog Truth) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Establish a repeatable, truthful delivery baseline and correct the command catalog so no command claims a shape the real npm CLI does not have — all without requiring a real npm account (which remains BLOCKED).

**Architecture:** Preserve the pure workflow modules. Add bounded real probes behind an opt-in boundary, fix catalog shapes against official npm docs, correct the OIDC generator to stage publish, and add GitHub Actions CI. Every task is independently testable and committed.

**Tech Stack:** TypeScript via tsx, Node 24.22.2, npm 11.19.1, node:test + tsx --test, node:sqlite, ESLint, GitHub Actions.

## Global Constraints

- Node pinned `24.22.2`, npm pinned `11.19.1` (package.json engines). Node binary at `D:/ProgramFiles/node24/node-v24.22.2-win-x64` — prepend to PATH for all commands.
- Evidence labels: contract pass never promotes a real gate. Never label mock/recording as real-service.
- Public docs and source comments in English (repo AGENTS.md language rule). User-facing dev notes in Chinese.
- Commit format: Conventional Commits with `[AI]` marker; e.g. `feat(doctor): [AI] add real executable probes`.
- Update `PLAN.md` after every commit with task/test/commit/push; never fabricate hashes.
- Update `docs/public-file-allowlist.txt` whenever tracked files are added/moved/deleted (Prompt.md §4.1).
- `docs/trusted-publishers` facts: stage publish requires npm ≥ 11.15.0 / Node ≥ 22.14.0; OIDC template must use `npm stage publish --provenance`, never direct `npm publish`; `npm-trust-verify` is a fabricated subcommand that must be removed from the catalog.
- Exit codes: 0 success, 1 operational, 2 usage, 3 policy, 4 user-action/PENDING/UNKNOWN_OUTCOME. CLI registry `unsupported`→4; npm-exec catalog `unsupported`→3.
- Every real external write requires explicit user authorization. npm test account is BLOCKED (whoami E401).
- No secrets in argv/env/logs/files; secret patterns: sk-, ghp_, github_pat_, AIza, AKIA, xox[baprs]-, JWT.

---

### Task 1: Correct the npm catalog shapes (stage view, trust apply, trust verify, trust revoke)

**Files:**
- Modify: `src/npm-exec.ts:84-97` (NPM_COMMAND_CATALOG entries)
- Modify: `src/commands.ts` (public `trust verify` route execution path)
- Test: `test/contract/npm-command-catalog.test.ts`, `test/security/trust-cli-security.test.ts`, `test/unit/npm-exec*.test.ts` if present

**Interfaces:**
- Consumes: existing `NpmCommandCatalogEntry`, `findManagedNpmCommand`.
- Produces: catalog with `npm-stage-inspect` shape `['stage','view','<stage-id>']`; `npm-trust-apply` shapes rebuilt to `['trust','github','--file','<f>','--repository','<r>','--allow-stage-publish']` and `['trust','github','<package>','--file','<f>','--repository','<r>','--allow-stage-publish']` (two concrete shapes because `sameShape` does exact token matching and has no optional-token support — never encode `[package]` as a literal token); no shape anywhere contains `--allow-publish`; no `npm-trust-verify` fabricated shape; `npm-trust-revoke` shape includes `--id <trust-id>`; public `trust verify` renders a real `trust list` read.

- [ ] **Step 1: Read the current catalog and its tests**
  Read `src/npm-exec.ts:72-98` and `test/contract/npm-command-catalog.test.ts` (and any test that asserts shape counts). Record the exact assertions that will break.

- [ ] **Step 2: Write failing tests for the corrected shapes**
  Add to `test/contract/npm-command-catalog.test.ts`:
  ```ts
  it('stage inspect uses the real npm stage view shape', () => {
    const entry = NPM_COMMAND_CATALOG.find(e => e.id === 'npm-stage-inspect');
    assert.deepEqual(entry?.shapes[0], ['stage', 'view', '<stage-id>']);
  });
  it('catalog contains no fabricated trust verify subcommand', () => {
    assert.equal(NPM_COMMAND_CATALOG.some(e => e.shapes.some(s => s[0] === 'trust' && s[1] === 'verify')), false);
  });
  it('trust revoke requires an id argument', () => {
    const entry = NPM_COMMAND_CATALOG.find(e => e.id === 'npm-trust-revoke');
    assert.ok(entry?.shapes[0].includes('--id'));
  });
  it('trust apply uses the real github shape with stage-only opt-in', () => {
    const entry = NPM_COMMAND_CATALOG.find(e => e.id === 'npm-trust-apply');
    assert.ok(entry?.shapes.some(s => s[1] === 'github' && s.includes('--allow-stage-publish')));
    assert.equal(entry?.shapes.some(s => s.includes('--allow-publish')), false);
    assert.equal(entry?.shapes.some(s => s.includes('[package]')), false);
  });
  ```

- [ ] **Step 3: Run tests to verify they fail**
  Run: `PATH=/d/ProgramFiles/node24/node-v24.22.2-win-x64:$PATH npm run test:contract`
  Expected: FAIL on the three new assertions.

- [ ] **Step 4: Implement the catalog corrections**
  In `src/npm-exec.ts`, change:
  - `entry('npm-stage-inspect', 'stage', 'unsupported', [['stage', 'inspect', '<stage-id>']], ...)` → `[['stage', 'view', '<stage-id>']]`
  - `entry('npm-trust-apply', ..., [['trust','apply','<package>','<repository>','<workflow>']], ...)` → two shapes: `[['trust','github','--file','<f>','--repository','<r>','--allow-stage-publish'], ['trust','github','<package>','--file','<f>','--repository','<r>','--allow-stage-publish']]`. Never emit `--allow-publish`. The `upstreamSourceRef` docsPage must point to `npm-trust`.
  - Remove `entry('npm-trust-verify', ... ['trust','verify','<package>'] ...)` entirely.
  - `entry('npm-trust-revoke', ..., [['trust','revoke','<package>']], ...)` → `[['trust','revoke','<package>','--id','<trust-id>']]`
  Update the public `trust verify` CLI edge so its execution route calls the real `trust list` boundary (keep the command name as a CLI alias; its rendered output must come from `trust list`). Update any docs/help strings that mention the fabricated shape. Keep the catalog at 23 entries after removal; update any count assertion to match.

- [ ] **Step 5: Run all tests to verify they pass**
  Run: `PATH=/d/ProgramFiles/node24/node-v24.22.2-win-x64:$PATH npm run test:contract && npm run test:unit && npm run test:security && npm run lint && npm run typecheck`
  Expected: all PASS, 0 fail.

- [ ] **Step 6: Update docs and commit**
  Update `docs/feature-status.md` and `README.md` command matrix if they mention the old shapes. Update `docs/public-file-allowlist.txt` only if tracked files changed. Record in `PLAN.md`.
  ```bash
  git add src/npm-exec.ts src/commands.ts test/contract/npm-command-catalog.test.ts docs/feature-status.md README.md PLAN.md docs/public-file-allowlist.txt
  git commit -m "fix(catalog): [AI] align npm stage/trust shapes with official commands"
  git push origin feat/production-integration
  ```

---

### Task 2: OIDC generator emits stage publish, not direct publish

**Files:**
- Modify: `src/oidc-workflow.ts:275-279` (publishCommand construction)
- Modify: `src/oidc-workflow.ts` (metadata: add `publishMode: 'stage-only'`)
- Test: `test/unit/oidc-workflow.test.ts`, `test/security/oidc-workflow-security.test.ts`, `test/contract/oidc-workflow-contract.test.ts`

**Interfaces:**
- Consumes: `generateOidcWorkflow(input)`, `validateTrigger`, `validateReviewedActions`. The success shape is `{ ok: true, workflow: { yaml, metadata } }` — tests must read `result.workflow.yaml` and `result.workflow.metadata`, never `result.yaml`/`result.metadata`.
- Produces: generated YAML contains `npm stage publish --provenance` (and `--access public` when scope present), never `npm publish --provenance`; metadata includes `publishMode:'stage-only'`.

- [x] **Step 1: Write failing tests**
  Add to `test/unit/oidc-workflow.test.ts`:
  ```ts
  it('stage-only template never emits direct npm publish', () => {
    const result = generateOidcWorkflow(validInputWithReviewedActions);
    assert.ok(result.ok);
    assert.match(result.workflow.yaml, /npm stage publish --provenance/);
    assert.doesNotMatch(result.workflow.yaml, /npm publish --provenance/);
    assert.equal(result.workflow.metadata.publishMode, 'stage-only');
  });
  ```
  And a scoped-package variant asserting `npm stage publish --provenance --access public`.

- [x] **Step 2: Verify failure**
  Run: `PATH=/d/ProgramFiles/node24/node-v24.22.2-win-x64:$PATH npm run test:unit`
  Expected: FAIL (current code emits `npm publish --provenance`).

- [x] **Step 3: Implement**
  Change `src/oidc-workflow.ts:275-277`:
  ```ts
  const publishCommand = registryScope.length > 0
    ? 'npm stage publish --provenance --access public'
    : 'npm stage publish --provenance';
  ```
  Add `publishMode: 'stage-only'` to `GeneratedWorkflowMetadata` interface and its construction. Keep `checkGeneratedWorkflow()` failing closed on any direct `npm publish` in a stage-only template; add that assertion to the static checker if not already present. `npm publish` remains available only as a separate explicit opt-in path, not in this generator.

- [x] **Step 4: Verify pass**
  Run: `PATH=/d/ProgramFiles/node24/node-v24.22.2-win-x64:$PATH npm run test:unit && npm run test:security && npm run test:contract && npm run typecheck && npm run lint`
  Expected: all PASS.

- [x] **Step 5: Commit**
  Update `docs/feature-status.md` OIDC row; update `PLAN.md`.
  ```bash
  git add src/oidc-workflow.ts test/unit/oidc-workflow.test.ts test/security/oidc-workflow-security.test.ts test/contract/oidc-workflow-contract.test.ts docs/feature-status.md PLAN.md
  git commit -m "fix(oidc): [AI] generate stage-only publish template"
  git push origin feat/production-integration
  ```

---

### Task 3: Doctor real bounded probes (opt-in)

> Controller correction 2026-11-29: the original task text assumed non-existent `DoctorInputs`/`Observation` types and a required `Config.probeMode`. The real model is `DoctorProbeInputs` (a keyed record of 12 `DoctorProbeResult` values with `state`/`detail`/`nextStep`/`evidence`/`probeFailed`) plus `createLocalDoctorInputs()` in `src/doctor-edge.ts`. This task is rewritten to extend that real model. Do NOT introduce a parallel `Observation[]` API.

**Files:**
- Modify: `src/doctor.ts` (add `createRealDoctorInputs()` boundary)
- Modify: `src/doctor-edge.ts` (merge real probes over local inputs when opted in)
- Modify: `src/config.ts` (add optional `probeMode?: 'offline' | 'local'`)
- Modify: `src/cli.ts` (pass loaded config into the doctor inputs factory at both call sites)
- Test: `test/integration/doctor.integration.test.ts`, `test/unit/doctor.test.ts`, `test/unit/config.test.ts`; create `test/security/doctor-security.test.ts` only if a real security assertion is needed, otherwise omit it from the commit

**Interfaces:**
- Consumes: existing `DoctorProbeInputs`, `DoctorProbeResult`, `DoctorComponentName`; `node:child_process` `execFileSync` with a 5000 ms timeout and `windowsHide: true`.
- Produces: `createRealDoctorInputs(config: Config): Partial<DoctorProbeInputs>` — returns ONLY the components actually probed (`node`, `npm`, `keepassCli`, `browser`, `git`); offline mode (missing/`'offline'`) returns `{}` and spawns nothing. Each probed component is a `DoctorProbeResult` with `state: 'READY' | 'NOT_CONFIGURED'`, a `detail` containing the observed version/path, and `evidence` of the exact form `source=<command with args>; observedAt=<ISO timestamp>` (the real type has `evidence`, not `evidenceSource`/`observedAt`). No credential access, no network call.
- `Config.probeMode` is OPTIONAL (backward-compatible: existing config files and ~15 test fixtures lack it, and making it required would break them). Add it to `ALLOWED_KEYS` and `ENUMS.probeMode = ['offline','local']`; treat missing as `'offline'`; reject any other value. `CONFIG_FIELD_ORDER` may include it — `JSON.stringify` omits `undefined`, so existing serialized configs stay byte-identical.

- [ ] **Step 1: Write failing integration test**
  Add to `test/integration/doctor.integration.test.ts` (using the real `DoctorProbeInputs` types already declared locally in that file):
  ```ts
  it('real probes report node version with evidence', () => {
    const inputs = doctorModule.createRealDoctorInputs({ probeMode: 'local' } as Config);
    const node = inputs.node;
    assert.ok(node);
    assert.equal(node.state, 'READY');
    assert.match(node.detail, new RegExp(process.version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(node.evidence ?? '', /^source=.*observedAt=\d{4}-\d{2}-\d{2}T/);
  });
  it('offline mode performs no process spawn', () => {
    const inputs = doctorModule.createRealDoctorInputs({} as Config);
    assert.deepEqual(inputs, {});
  });
  it('invalid probeMode is rejected by config validation', () => {
    // add to test/unit/config.test.ts using an invalid enum value
  });
  ```

- [ ] **Step 2: Verify failure**
  Run: `PATH=/d/ProgramFiles/node24/node-v24.22.2-win-x64:$PATH npm run test:integration`
  Expected: FAIL (`createRealDoctorInputs` not defined).

- [ ] **Step 3: Implement bounded real probes**
  In `src/doctor.ts` add `createRealDoctorInputs(config: Config): Partial<DoctorProbeInputs>`:
  ```ts
  export function createRealDoctorInputs(config: Config): Partial<DoctorProbeInputs> {
    if (config.probeMode !== 'local') return {};
    const observedAt = new Date().toISOString();
    const observe = (component: DoctorComponentName, command: string, args: readonly string[]): DoctorProbeResult => {
      const source = `${command} ${args.join(' ')}`.trim();
      try {
        const out = execFileSync(command, [...args], { encoding: 'utf8', timeout: 5000, windowsHide: true });
        return {
          state: 'READY',
          detail: `path=${command}; version=${out.trim()}`,
          nextStep: 'none',
          evidence: `source=${source}; observedAt=${observedAt}`
        };
      } catch {
        return {
          state: 'NOT_CONFIGURED',
          detail: `probe failed for ${component}`,
          nextStep: `install or configure ${component}`,
          evidence: `source=${source}; observedAt=${observedAt}`,
          probeFailed: true
        };
      }
    };
    return {
      node: observe('node', process.execPath, ['--version']),
      npm: observe('npm', 'npm', ['--version']),
      keepassCli: observe('keepassCli', 'keepassxc-cli', ['--version']),
      browser: observe('browser', 'chrome', ['--version']),
      git: observe('git', 'git', ['--version'])
    };
  }
  ```
  In `src/config.ts`, add optional `probeMode?: 'offline' | 'local'` to `Config`, to `ALLOWED_KEYS`, and `ENUMS.probeMode = ['offline','local']`; missing stays valid and means `'offline'`. In `src/doctor-edge.ts`, add an exported factory that overlays real results onto local ones, e.g. `createDoctorInputs(config: Config, env?, nodeVersion?, nodePath?): DoctorProbeInputs` returning `{ ...createLocalDoctorInputs(env, nodeVersion, nodePath), ...createRealDoctorInputs(config) }`. In `src/cli.ts`, replace both `createLocalDoctorInputs()` calls with `createDoctorInputs(config)` using the already-loaded config (or load it with the existing config helper). Keep offline as default: normal operation spawns nothing.

- [ ] **Step 4: Verify pass**
  Run: `PATH=/d/ProgramFiles/node24/node-v24.22.2-win-x64:$PATH npm run test:integration && npm run test:unit && npm run test:security && npm run test:contract && npm run lint && npm run typecheck`
  Expected: all PASS.

- [ ] **Step 5: Commit**
  Update `README.md` doctor section; `docs/feature-status.md`; `PLAN.md`.
  ```bash
  git add src/doctor.ts src/doctor-edge.ts src/config.ts src/cli.ts test/integration/doctor.integration.test.ts test/unit/doctor.test.ts test/unit/config.test.ts README.md docs/feature-status.md PLAN.md
  git commit -m "feat(doctor): [AI] add bounded opt-in real environment probes"
  git push origin feat/production-integration
  ```
  Add `test/security/doctor-security.test.ts` to the commit only if you created it with a real assertion.

---

### Task 4: GitHub Actions CI

**Files:**
- Create: `.github/workflows/ci.yml`
- Modify: `docs/public-file-allowlist.txt` (add the new tracked file)
- Test: YAML structure validated by a unit test in `test/unit/ci-workflow.test.ts`

**Interfaces:**
- Consumes: package.json scripts.
- Produces: CI workflow running lint, typecheck, 7 test suites, license, public-hygiene on push/PR; matrix `ubuntu-latest` and `windows-latest` with Node 24.22.2 / npm 11.19.1.

- [ ] **Step 1: Write a failing test for CI file presence and required steps**
  Add `test/unit/ci-workflow.test.ts`:
  ```ts
  import { readFileSync } from 'node:fs';
  it('CI runs the full local gate', () => {
    const yaml = readFileSync('.github/workflows/ci.yml', 'utf8');
    for (const cmd of ['npm run lint','npm run typecheck','npm run test:unit','npm run test:contract','npm run test:integration','npm run test:security','npm run test:webauthn:contract','npm run test:phase-gates','npm run test:e2e','npm run check:license','npm run check:public-hygiene']) {
      assert.ok(yaml.includes(cmd), `missing ${cmd}`);
    }
  });
  ```

- [ ] **Step 2: Verify failure**
  Run: `PATH=/d/ProgramFiles/node24/node-v24.22.2-win-x64:$PATH npm run test:unit`
  Expected: FAIL (file missing).

- [ ] **Step 3: Create the workflow**
  Create `.github/workflows/ci.yml`:
  ```yaml
  name: CI
  on:
    push:
      branches: [main, 'feat/**']
    pull_request:
  jobs:
    gate:
      strategy:
        matrix:
          os: [ubuntu-latest, windows-latest]
      runs-on: ${{ matrix.os }}
      steps:
        - uses: actions/checkout@v4
        - uses: actions/setup-node@v4
          with:
            node-version: '24.22.2'
        - run: npm ci
        - run: npm run lint
        - run: npm run typecheck
        - run: npm run test:unit
        - run: npm run test:contract
        - run: npm run test:integration
        - run: npm run test:security
        - run: npm run test:webauthn:contract
        - run: npm run test:phase-gates
        - run: npm run test:e2e
        - run: npm run check:license
        - run: npm run check:public-hygiene
  ```
  Add `.github/workflows/ci.yml` to `docs/public-file-allowlist.txt`.

- [ ] **Step 4: Verify pass**
  Run: `PATH=/d/ProgramFiles/node24/node-v24.22.2-win-x64:$PATH npm run test:unit && npm run check:public-hygiene && npm run lint && npm run typecheck`
  Expected: all PASS.

- [ ] **Step 5: Commit**
  Record in `PLAN.md`.
  ```bash
  git add .github/workflows/ci.yml test/unit/ci-workflow.test.ts docs/public-file-allowlist.txt PLAN.md
  git commit -m "ci: [AI] add full local gate workflow for Linux and Windows"
  git push origin feat/production-integration
  ```

---

## Deferred tasks (blocked by npm test account — do not start)

- Task 5: Real npm process runner with PTY/ConPTY (Phase 3) — requires npm login for `whoami` proof; can start the PTY stub replacement with read-only commands, but the real-gate cannot PASS until account available.
- Task 6: KeePassXC real CLI adapter (Phase 3) — KDBX ready; manual-confirm path agreed.
- Task 7: Batch executor + registry reconciliation (Phase 4).
- Task 8: Stage-first publish adapter (Phase 5) — requires disposable npm package.
- Task 9: Trust/OIDC real adapter (Phase 6) — requires disposable npm package + test repo workflow.
- Task 10: Distribution (Phase 7) — requires all real gates.

## Self-review checklist (completed by author)

- [x] Every spec section has a task or is explicitly deferred with a reason.
- [x] No placeholders ("TBD", "implement later", "add error handling") remain.
- [x] Types/functions are consistent across tasks (`createRealDoctorInputs`, `publishMode`, catalog ids).
- [x] Global constraints copied verbatim from the spec where binding.
