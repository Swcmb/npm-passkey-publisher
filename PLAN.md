# PLAN.md — KeePassXC Real Adapter Progress (Task 6)

> Branch: `feat/keepass-real-adapter` (from `origin/main` @ `a841b70`)
> Spec: `project-context/specs/keepass-real-adapter-spec.md` (independent review pending)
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
### K1 — Correct argv shape + allowlist
- [ ] Remove `--no-interactive`; add `-k/--key-file`, `--no-password`, `-a/--attributes`, `-q/--quiet`; route field reads through `-a <name>`.
- [ ] Contract tests assert exact real shapes + reject fabricated token.
- Commit: pending · Push: pending

### K2 — Real runner + enablement gate
- [ ] Real `KeepassCliRunner`: `execFileSync`, timeout, `windowsHide`, no `shell:true`, redaction, `env:{}`.
- [ ] Opt-in enablement switch; default stays contract/recording; no fake flipped to default; fail-closed.
- [ ] Public CLI caller behind gate; security tests.
- Commit: pending · Push: pending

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
- pending
