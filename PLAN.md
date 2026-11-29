# PLAN.md — Production Integration Progress

> Branch: `feat/production-integration` (from `origin/main` @ `a841b70`)
> Spec: `project-context/specs/production-implementation-spec.md` (DocReview VERDICT: PASS 2026-11-29)
> Plan: `docs/superpowers/plans/2026-11-29-production-phase1-baseline.md`
> Last updated: 2026-11-29

## Environment baseline (verified)

| Item | Value |
|---|---|
| Node | v24.22.2 at `D:/ProgramFiles/node24/node-v24.22.2-win-x64` (prepend to PATH; not on global PATH) |
| npm | 11.19.1 (satisfies Stage/Trust ≥ 11.15.0) |
| Baseline tests | 343 unit / 180 contract / 19 integration / 162 security / 9 webauthn-contract / 4 phase-gates / 47 e2e = 764 pass, 0 fail |
| Baseline gates | lint, typecheck, check:license, check:public-hygiene all pass |
| Real npm read | `npm view isexe version` → 4.0.0 (works); `npm whoami` → E401 (BLOCKED: no test account) |
| KDBX | `D:/npm-passkey-test-resources/npm-passkey-test.kdbx` + `test-db.keyfile`, entry `npm-test-placeholder` |
| GitHub test repo | `Swcmb/npm-passkey-publisher-test` (private) |

## Setup (done, no commit — local state only)

- [x] Install Node 24.22.2 / npm 11.19.1 → verified `node -v` / `npm -v`
- [x] Branch `feat/production-integration` created from `origin/main` and pushed
- [x] Baseline full gate run → 764 pass
- [x] Spec written + DocReview PASS
- [x] Implementation plan written

## Tasks

### Task 1 — Correct npm catalog shapes
- [x] Implement (stage view / trust apply github stage-only / remove trust-verify / trust revoke --id)
- Verification: `npm run test:contract && npm run test:unit && npm run test:security && npm run lint && npm run typecheck`
- Commit: `1b73e67` (fix(catalog): [AI] align npm stage/trust shapes with official commands)
- Push: `origin/feat/production-integration @ 42f1db0` (routine push; final head after docs hash backfill)
- Unresolved: none

### Task 2 — OIDC stage publish
- [x] Implement (`npm stage publish --provenance`, never direct)
- Verification: `npm run test:unit && npm run test:security && npm run test:contract && npm run typecheck && npm run lint`
- Commit: `4c12ac0` (fix(oidc): [AI] generate stage-only publish template)
- Push: `origin/feat/production-integration @ 2368808` (routine push; final head after docs hash backfill)
- Unresolved: none

### Task 3 — Doctor real bounded probes
- [x] Implement (opt-in `probeMode: local`, offline default)
- Verification: `npm run test:integration && npm run test:unit && npm run test:security && npm run test:contract && npm run lint && npm run typecheck`
- Commit: `e9d4e7d` (feat(doctor): [AI] add bounded opt-in real environment probes)
- Push: `origin/feat/production-integration @ cf319bf` (routine push; final head after the Windows-npm-probe fix)
- Unresolved: none

### Task 4 — GitHub Actions CI
- [x] Implement (Linux + Windows matrix, full local gate)
- Verification: `npm run test:unit && npm run check:public-hygiene && npm run lint && npm run typecheck`
- Commit: `c5f4d60` (ci: [AI] add full local gate workflow for Linux and Windows); `e460f98` (test: [AI] make pack executor quoting assertion cross-platform)
- Push: `origin/feat/production-integration @ 09ba0b6` (routine push; final head after docs hash backfill)
- Unresolved: none (CI run 46237881571 PASS on both ubuntu-latest and windows-latest)

### Deferred (blocked)
- Task 5 Real npm PTY runner — blocked: npm test account (whoami E401)
- Task 6 KeePassXC real CLI — KDBX ready, manual-confirm agreed, can start after baseline
- Task 7 Batch executor + registry reconciliation — blocked: disposable package
- Task 8 Stage-first publish adapter — blocked: disposable package
- Task 9 Trust/OIDC real adapter — blocked: disposable package + repo workflow
- Task 10 Distribution — blocked: all real gates must pass first

## Git checkpoint log

| Date | Commit | Description | Push |
|---|---|---|---|
| 2026-11-29 | 1b73e67 | Task 1 catalog shapes | origin/feat/production-integration @ 1b73e67 |
| 2026-11-29 | 4c12ac0 | Task 2 OIDC stage publish | origin/feat/production-integration @ 4c12ac0 |
| 2026-11-29 | e9d4e7d | Task 3 doctor bounded probes (+ cf319bf Windows npm probe fix) | origin/feat/production-integration @ cf319bf |
| 2026-11-29 | c5f4d60 | Task 4 CI workflow (+ e460f98 cross-platform test fix) | origin/feat/production-integration @ 09ba0b6 |
| 2026-11-29 | e22b3ae | Final minor accuracy + least-privilege fixes | origin/feat/production-integration @ e22b3ae |
| 2026-11-29 | 1e09699 | Final-fix: reconcile feature status + tighten review findings | origin/feat/production-integration @ 1e09699 (CI run 46239100718 success both OSes) |
| 2026-11-29 | 4702890 | Final-merge-gate: reconcile 6 remaining public-doc truth statements | origin/feat/production-integration @ 4702890 (CI run 46239886081 success both OSes) |

## Final verification (2026-11-29)
- Final head: `4702890` (local == origin/feat/production-integration).
- Full local gate at head 1e09699 and re-verified after doc fix at 4702890: 11 commands pass, 782 tests / 0 fail (unit 349, contract 187, integration 22, security 164, webauthn 9, phase-gates 4, e2e 47); check:license + check:public-hygiene ok.
- CI: run 46239100718 (head 1e09699) and run 46239886081 (head 4702890) both success on ubuntu-latest + windows-latest.
- Final whole-branch review round 1 (a841b70..e22b3ae): Important finding = docs truth drift; fixed by 1e09699.
- Final whole-branch review round 2 (a841b70..1e09699): `Ready to merge with fixes` — 6 Medium public-doc stale statements; fixed by 4702890.
- Independent re-review of 4702890: `Ready to merge` — 6/6 fixes PASS, four-file catalog口径 self-consistent (23 entries/24 shapes/3 supported/20 unsupported), no Critical/High/Medium, no夸大 (Contract/Recording != real integration).
- Mandatory OCR gate: Non-DSH local Delegation Mode across all task/final commits; code changes fully reviewed; `.md` docs excluded by OCR unsupported_ext (0 reviewable for docs-only checkpoints) — covered by full local gate + independent DocReview/reviewer.
- Merge/PR: pending explicit user authorization (Prompt.md §2.1 — PR #9 untouched; no remote write without authorization).
