// SPDX-License-Identifier: GPL-3.0-or-later
# SDD Implementation Plan — Phase 1 Doctor real environment probes

> Spec: `project-context/specs/phase1-doctor-probes-spec.md` — independent review
> round 1 FAIL (5H/4M/3L) → round 2 FAIL (2H/3M/2L) → round 3 **VERDICT: PASS (implementation-ready)**.
> Branch precondition: `phase1-doctor-probes` stacked from `ci-baseline` @ `faffa59`
> (NOT `main`, NOT PR #17 head). `origin/main` @ a841b70 lacks Task 1–10 code.
> External-write authorization: user standing instruction "continue everything, do not ask again", 2026-11-29.

## P0 — Preconditions
- [x] Confirm `git branch --show-current` is `phase1-doctor-probes` and HEAD is `faffa59`.
- [x] Confirm spec review round 3 is PASS with no blocking finding.
- [ ] Re-run full 11-gate on the baseline; record green before starting.

## P1 — RED (failing tests first)
- [ ] Add `test/unit/doctor-probes.test.ts` (SPDX) importing `createDoctorRealProbes`
      from `../../src/doctor-probes.js`. RED: `ERR_MODULE_NOT_FOUND`.
      Cases per spec §6.2: offline zero calls, five successes with path+version evidence,
      npm path candidate honesty, failure matrix, keepass absent, browser platform
      candidates, win32/non-win32 npm argv, env allowlist, network policy block,
      status path, evidence chain, offline byte-identical.
- [ ] Add `test/contract/doctor-probe-boundary.test.ts` (SPDX): forbidden literals
      absent in cli.ts/commands.ts/doctor-edge.ts; offline `createDoctorInputs()`
      calls neither injected `exec` nor `exists`.
- [ ] Add `test/security/doctor-probe-security.test.ts` (SPDX): no secret in rendered
      evidence, allowlisted env only, timeout → `probeFailed: true`.
- [ ] Confirm RED via `npm run test:unit`.

## P2 — GREEN (implementation)
- [ ] Add `src/doctor-probes.ts` (SPDX): `createDoctorRealProbes(deps?)` with injectable
      `exec/exists/env/now/platform/nodePath/npmPath`. Bounded `execFileSync` 5s timeout,
      allowlisted child env, redaction, fixed enum reasons, platform-aware PATH/roots,
      Edge-then-Chrome existence detection, no bundled Chromium, no network.
- [ ] Modify `src/doctor.ts` (SPDX already present): add `ProbeEvidenceStatus`,
      `DoctorEvidence`, `evidenceDetail` on `DoctorProbeResult`/`DoctorComponentState`,
      `probeMode`/`networkProbe` on `DoctorProbeInputs`. Derive all four `networkPolicy`
      strings in `collectDoctorSnapshot`. Pass evidence through `sanitizeProbeResult`
      with redaction and `observedAt:'unavailable'` fallback. Render `probes:` section
      only when evidenceDetail exists; keep offline output byte-identical.
- [ ] Modify `src/doctor-edge.ts`: add `createDoctorInputs(options?)` composing
      `createLocalDoctorInputs()` + `createDoctorRealProbes()` + network override +
      `probeMode`/`networkProbe`. Keep `createLocalDoctorInputs()` intact.
- [ ] Modify `src/cli.ts:119,166`: use `createDoctorInputs()` in both status and doctor
      paths; do not add forbidden literals or CLI flags.
- [ ] Re-run targeted: `npm run test:unit`, `npm run test:contract`,
      `npm run test:integration`, `npm run test:security`.

## P3 — Integration gate + docs truth
- [ ] Add `test/integration/doctor-probes.integration.test.ts` (SPDX): opt-in via
      `NPM_PASSKEY_REAL_DOCTOR_PROBES=1`, default `# NPM_PASSKEY_REAL_DOCTOR_PROBES`
      skip, exit 0. No real write; version probes only.
- [ ] Update `docs/public-file-allowlist.txt` with every new tracked file:
      `project-context/specs/phase1-doctor-probes-spec.md`,
      `docs/superpowers/plans/2026-11-29-phase1-doctor-probes.md`,
      `src/doctor-probes.ts`, `test/unit/doctor-probes.test.ts`,
      `test/contract/doctor-probe-boundary.test.ts`,
      `test/security/doctor-probe-security.test.ts`,
      `test/integration/doctor-probes.integration.test.ts`. No stale entries.
- [ ] Update truth docs: `docs/feature-status.md` Doctor row,
      `docs/architecture.md`, `docs/phase-gates.md`, README, `src/commands.ts`
      effects text. Hosted CI skip and real-service boundaries stay honest.
- [ ] Update `PLAN.md` and `.superpowers/sdd/progress.md` with the Phase 1 record.
      Record Phase 1 real gate as PENDING until the opt-in integration evidence
      object exists (`P1-doctor-probe-local`).

## P4 — Full gate, OCR, commit, push, PR
- [ ] Full 11-gate on reference host: 11 pass / 0 fail; record **actual** counts.
- [ ] OCR: Non-DSH local `ocr` CLI, probe runtime/mode first, Delegation Mode.
      Review every reviewable file + all task-relevant excluded `.md`/`test/` files;
      fix findings; rerun. Evidence under `.superpowers/sdd/cce/` (gitignored).
- [ ] Stage all new files + allowlist together; inspect `git diff --cached`; commit
      with `feat(doctor): [AI] Phase 1 - opt-in real environment probes` style message.
- [ ] Push `phase1-doctor-probes`; create a **stacked** PR with base `ci-baseline`
      (NOT `main`) and an honest evidence-boundary description (contract/unit tests
      are not real-service evidence; Phase 1 real gate remains PENDING until the
      opt-in integration evidence is recorded). Record SHA/PR number.
- [ ] Backfill commit SHA / PR number into `PLAN.md` in a follow-up hygiene commit, push.

## Verification commands
```
npm run lint && npm run typecheck && npm run test:unit && npm run test:contract \
&& npm run test:integration && npm run test:security && npm run test:webauthn:contract \
&& npm run test:phase-gates && npm run test:e2e && npm run check:license \
&& npm run check:public-hygiene
```
