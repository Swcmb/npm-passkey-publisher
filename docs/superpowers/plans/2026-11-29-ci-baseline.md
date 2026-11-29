// SPDX-License-Identifier: GPL-3.0-or-later
# SDD Implementation Plan — P0 CI Baseline

> Spec: `project-context/specs/ci-baseline-spec.md` — independent review round 1 FAIL →
> round 2 FAIL → round 3 **VERDICT: PASS (implementation-ready)**.
> Branch precondition: current HEAD is PR #16's head; `origin/main` @ a841b70 has NO
> Task 1–9 code, so branch from `origin/agent/task-9-playwright-real-webauthn` as a
> stacked PR (base = that branch). Never branch from `main`, never commit on PR #16's head.
> External-write authorization: user standing instruction for this task, 2026-11-29.

## P0 — Preconditions
- [ ] `git fetch origin`; confirm current HEAD is the PR #16 head.
- [ ] NOTE: `origin/main` @ a841b70 has NO Task 1–9 code (no node-pty/playwright/webauthn).
      Branching from main would guard an empty baseline. Use stacked-PR base like #15/#16:
      `git switch -c ci-baseline origin/agent/task-9-playwright-real-webauthn`.
- [ ] Confirm `git branch --show-current` is not any PR #10–#16 headRefName.
- [ ] Re-run full 11-gate on the task-9 baseline; record green.

## P1 — RED (failing tests first)
- [ ] Add `test/unit/system-browser.test.ts` (SPDX header) with injected env +
      `deps.installRoots` + `deps.exists` + `deps.platform` (host-independent on any runner).
      Cases: msedge path, chrome only, both→msedge, empty→NO_SYSTEM_BROWSER,
      EXPLICIT_SKIP (with Edge), both vars→EXPLICIT_SKIP, invalid channel→INVALID_CHANNEL_OVERRIDE,
      valid override but absent→NO_SYSTEM_BROWSER, valid override present→channel,
      linux candidate names, darwin `.app` candidate paths, no bundled string.
      Every existence-dependent case asserts the injected `exists` was consulted
      (call count > 0); short-circuit cases assert it was not consulted — no no-op tests.
      RED: import of `detectSystemBrowser` from `../../test/integration/system-browser.js` fails (module absent).
- [ ] Add integration gate RED proof inside `test/unit/system-browser.test.ts`: spawn one
      integration file as a child with `NPM_PASSKEY_SKIP_REAL_BROWSER=1`, assert TAP
      `# EXPLICIT_SKIP` and exit 0. RED until the helper exists and the integration test uses it.
- [ ] Confirm RED: `npm run test:unit` fails with ERR_MODULE_NOT_FOUND.

## P2 — GREEN (implementation)
- [ ] Add `test/integration/system-browser.ts` (SPDX header): `detectSystemBrowser(env?, deps?)`.
      Precedence EXPLICIT_SKIP > INVALID_CHANNEL_OVERRIDE > valid override (still verify
      existence) > auto-detect (PATH + platform paths, msedge first) > NO_SYSTEM_BROWSER.
      No bundled Chromium ever; fixed enum skip reasons, no path echo. `deps.platform`
      replaces `process.platform`; `defaultInstallRoots(env, platform)` reads the injected
      env; darwin candidates use `.app/Contents/MacOS` bundle paths.
- [ ] Modify `test/integration/webauthn-playwright-real.integration.test.ts`: use
      `detectSystemBrowser` result; channel from detection; test titles dynamic; `skip`
      reason when absent. Preserve real-Edge execution on this host (no regression).
- [ ] Re-run targeted: `npm run test:unit` (new tests pass), `npm run test:integration`
      (real-Edge cases still execute: 0 fail; skipped cases report a reason).

## P3 — CI workflow + docs truth
- [ ] Add `.github/workflows/ci.yml` (SPDX comment header): triggers push:main + pull_request;
      `permissions: contents: read`; job `gates` on ubuntu-latest with
      `timeout-minutes: 20`; workflow-level `concurrency` group keyed on workflow + ref
      with `cancel-in-progress: true`; actions/checkout@v4, actions/setup-node@v4
      (node 24.22.2, cache npm); steps: npm ci → 11 gates as separate named steps;
      `test:integration` step env `NPM_PASSKEY_SKIP_REAL_BROWSER=1`; no secrets,
      no third-party actions, no matrix, no continue-on-error.
- [ ] Add all three new files to `docs/public-file-allowlist.txt` in the same batch
      (`.github/workflows/ci.yml`, `test/integration/system-browser.ts`,
      `test/unit/system-browser.test.ts`); no stale entries.
- [ ] Update `docs/feature-status.md`: CI row from "Not implemented" to
      "Contract-only (static gate runner on ubuntu; no real-service evidence)", with the
      skip visibility and evidence boundary; hosted skip is "configured", never "observed";
      do not promote PENDING features.
- [ ] Update `devnotes/DEVNOTES.md` §2 (CI row), §8 (hygiene note), §9 checklist CI item
      with the same configured-vs-observed distinction.
- [ ] Update `PLAN.md` and `.superpowers/sdd/progress.md` (if present) with Task 10 record.

## P4 — Full gate, OCR, commit, push, PR
- [ ] Full 11-gate on reference host (Edge present): 11 pass / 0 fail; record actual counts;
      assert the two real-browser tests are NOT skipped (no `# EXPLICIT_SKIP`) on this host.
- [ ] OCR: Non-DSH local `ocr` CLI, probe runtime/mode first, Delegation Mode by default.
      Review every reviewable file + the excluded task-relevant files; fix findings; rerun.
      Evidence under `.superpowers/sdd/cce/` (gitignored local-only).
- [ ] Stage all new files + allowlist together; inspect `git diff --cached`; commit with
      `feat(ci): [AI] Task 10 - P0 GitHub Actions CI baseline` style message.
- [ ] Push `ci-baseline` to origin; create a **stacked** PR with base
      `origin/agent/task-9-playwright-real-webauthn` (NOT `main`) and an honest
      evidence-boundary description (CI green ≠ real-service verified; skip is configured).
      Record SHA/PR number.
- [ ] Backfill commit SHA / PR number into `PLAN.md` in a follow-up hygiene commit, push.

## Verification commands
```
npm run lint && npm run typecheck && npm run test:unit && npm run test:contract \
&& npm run test:integration && npm run test:security && npm run test:webauthn:contract \
&& npm run test:phase-gates && npm run test:e2e && npm run check:license \
&& npm run check:public-hygiene
```
