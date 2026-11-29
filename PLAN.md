# PLAN.md — KeePassXC Real Adapter Progress (Task 6)

> Branch: `feat/keepass-real-adapter` (from `origin/main` @ `a841b70`)
> Spec: `project-context/specs/keepass-real-adapter-spec.md` (independent review VERDICT: PASS)
> Global spec: `project-context/specs/production-implementation-spec.md` (§6.2 KeePassXC adapter contract)
> Last updated: 2026-11-29

## Environment baseline (verified, real observations)
| Item | Value |
|---|---|
| Node | v24.22.2 at `D:/ProgramFiles/node24/node-v24.22.2-win-x64` (prepend to PATH) |
| npm | 11.19.1 |
| keepassxc-cli | 2.8.0 (real; `--version` observed) |
| Test KDBX | `D:/npm-passkey-test-resources/npm-passkey-test.kdbx` + `test-db.keyfile`, entry `npm-test-placeholder` (keyfile-only, no master password) |
| Real read (observed) | `show -k <keyfile> --no-password <db> <entry>` → summary; `-a Username -a URL` → `test-user` / `https://registry.npmjs.org` |
| Fabricated arg | `--no-interactive` is NOT accepted by real `show`; must be removed |
| Public CLI | no KeePassXC caller today; adapter used only in tests via injected strict fake (stdin forbidden) |

## Tasks (SDD)
### K1 — Correct argv shape + allowlist — DONE
- [x] Remove `--no-interactive`; add `-k/--key-file`, `--no-password`, `-a/--attributes`, `-q/--quiet`; route field reads through `-a <name>`.
- [x] Contract tests assert exact real shapes + reject fabricated token.
- Commit: `970f580` · Push: done · Review: Approved (0 Critical/0 High/0 Medium, controller diff review)
- Verified: contract 185/185, security 162/162, lint OK, typecheck OK.

### K2 — Real runner + enablement gate — DONE (review pending)
- [x] Real `KeepassCliRunner`: `execFileSync`, timeout, `windowsHide`, no `shell:true`, redaction, `env:{}`.
- [x] Opt-in enablement switch; default stays contract/recording; no fake flipped to default; fail-closed.
- [x] Public CLI caller behind gate (`auth keepass-read`, registered `hidden: true` to satisfy docs-truth; 6 existing hidden precedents); security tests.
- Commit: `c517439` · Push: done (`970f580..c517439`) · Review: independent reviewer dispatched
- Verified: unit 348/348, security 169/169, contract 185/185, lint OK, typecheck OK.
- Deviations from brief (both approved by controller after verification): (1) `hidden: true` needed for docs-truth; (2) allowlist backfilled 4 baseline-tracked files (PLAN.md, SDD plan, 2 specs) that were missing since `970f580` — C-16 reproduced as failing on baseline HEAD; no content changes to those files.

### K3 — Integration + docs truth
- [ ] Real keyfile-only reads against isolated KDBX (version, summary, attribute); negatives: missing entry, wrong keyfile, protected attribute disabled.
- [ ] Evidence labels: real → `Integration-tested (real local CLI/KDBX)`; default → `Contract only`; Passkey/Registry/OIDC → `PENDING`.
- [ ] Update feature-status.md, README, allowlist.
- Commit: pending · Push: pending

## Deferred / blocked
- stdin password path for password-bearing DB — out of scope (strict fake forbids stdin; no such DB in scope).
- Passkey signing / browser integration — BLOCKED by user decision (manual confirm accepted).
- npm PTY runner (Task 5), batch executor (7), Stage (8), Trust/OIDC (9), distribution (10) — separate branches/resources.

## Verification log
- 2026-11-29 · K1 · contract 185/185, security 162/162, lint OK, typecheck OK · commit `970f580`
- 2026-11-29 · K2 (implementer-reported, controller re-verification pending) · unit 348/348, security 169/169, contract 185/185, lint OK, typecheck OK · commit `c517439` · Node v24.22.2 / npm 11.19.1
- 2026-11-29 · C-16 baseline check · `git ls-tree HEAD` vs baseline allowlist → 4 tracked files missing (PLAN.md, SDD plan, 2 specs); reproduced failure at `970f580`; fixed in K2 allowlist backfill.
