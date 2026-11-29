# KeePassXC Real Adapter Specification — Task 6

> Status: Draft for independent review. Snapshot 2026-11-29, branch `feat/keepass-real-adapter`.
> Source of truth: this repository's source/tests + real `keepassxc-cli 2.8.0` observed on Windows 11 x64.
> Terminology: "contract" = injected fake/recording boundary; "real" = observed against the actual local CLI/KDBX. A contract pass never promotes a real gate. This spec governs **only** the KeePassXC read-only CLI adapter; npm PTY runner, batch executor, Stage/Trust/OIDC adapters and distribution remain out of scope.

## 1. Problem and objective

`src/keepass-adapter.ts` is a pure, injectable read-only adapter. Its real CLI boundary (`KeepassCliRunner`) is injected in tests via `test/fakes/strict-keepass-cli.ts`, but **no public CLI caller exists** and the adapter constructs at least one argv token that the real `keepassxc-cli 2.8.0` does not accept. The objective is to deliver a real, enablement-gated KeePassXC CLI adapter that reads an isolated KDBX through the actual local binary, with honest evidence layering — without flipping a fake to a default, without exposing secrets, and without touching npm Registry / OIDC / Stage / Passkey signing.

## 2. Verified real CLI facts (observed, not assumed)

All commands below were executed against the real binary at `keepassxc-cli 2.8.0` on Windows 11 x64; outputs are the actual observed results.

| Purpose | Real command shape | Observed result |
|---|---|---|
| Version | `keepassxc-cli --version` | `keepassxc-cli 2.8.0` |
| Summary read (keyfile-only DB) | `keepassxc-cli show -k <keyfile> --no-password <db> <entry>` | Fields including `Password: PROTECTED`, `URL: ...` |
| Attribute read (keyfile-only DB) | `keepassxc-cli show -k <keyfile> --no-password -a <attr> [-a <attr>...] <db> <entry>` | One value per line, in argument order |
| Missing/invalid option | `<any> --no-interactive ...` | Rejected: `未知选项"no-interactive"` (exit non-zero) |

Real `show` options accepted by 2.8.0: `-q/--quiet`, `-k/--key-file <path>`, `--no-password`, `-y/--yubikey`, `-t/--totp`, `-a/--attributes <attr>` (repeatable), `-s/--show-protected`, `--all`, `--show-attachments`, `-?/-h/--help`. Positional arguments: `database`, `entry`.

**Consequences (authoritative for this task):**
- `--no-interactive` is fabricated for `show`/`open` and MUST be removed everywhere it is constructed or allowlisted.
- `--notes`, `--username`, `--url` are attribute *names*, not standalone flags. Field-specific reads MUST use `-a <attribute>`.
- The isolated test DB is **keyfile-only** (created with `--no-password -k <keyfile>`; entry `npm-test-placeholder`). It has no master password, so the real runner MUST support `-k <keyfile> --no-password` and MUST NOT require a stdin password for this DB. A stdin password path is out of scope for this task (strict fake forbids stdin; no password-bearing DB is in scope).
- Protected-attribute / passkey-attribute reads remain disabled unless an explicitly documented, separately authorized experiment opt-in is set; they are never described as a stable signing API.

## 3. Scope (in / out)

**In scope:**
1. Correct argv construction + allowlist in `src/keepass-adapter.ts` to match real 2.8.0 shapes.
2. A real `KeepassCliRunner` implementation using `execFileSync` (no `shell:true`), bounded timeout, `windowsHide`, argv allowlist, and output redaction.
3. A public enablement gate: default remains contract/recording; real adapter is opt-in via an explicit config/environment switch; no fake flipped to default.
4. Contract + integration + security tests for real keyfile-only reads and negative cases.
5. Public documentation of the real capability and its evidence label.

**Out of scope:** stdin password prompt path for password-bearing DBs; TOTP/protected-attribute reads beyond the existing verified-fake contract; YubiKey; Passkey signing/browser integration; any npm Registry / Stage / Trust / OIDC real write; distribution/bin entry.

## 4. Security invariants (must hold)

1. No secret in argv, env, config, logs, manifests, state DB, temp files, or returned result. Keyfile path is a filesystem path, not a secret value; it MUST be redacted from any returned text if it fails the safe-detail pattern.
2. Real runner MUST NOT use `shell:true`; argv MUST be passed as an array; only allowlisted tokens may be constructed by the adapter.
3. Child env: adapter constructs `env: {}` — no inherited secrets. Real runner MUST NOT add secret-pattern env vars.
4. Output MUST pass through `redact()`; exit codes mapped per global contract (0 success, 1 operational, 2 usage, 3 policy block, 4 user action / PENDING).
5. Keyfile-only DB: no password is required; the runner MUST NOT invent or prompt for one. Absence of a secure prompt for keyfile-only mode is valid.
6. Real adapter is opt-in only; default CLI behavior is unchanged (contract/recording). Failure to enable must fail closed, never silently fall back to a fake that claims real results.

## 5. Tasks (SDD units)

Each task is independently verifiable; run its tests, review diff, commit, push, update `PLAN.md`.

- **K1 — Correct argv shape + allowlist.** Remove `--no-interactive`; add `-k/--key-file`, `--no-password`, `-a/--attributes`, `-q/--quiet` to allowlist; route `--username/--url/--notes` reads through `-a <name>`; keep `--version`. Update contract tests to assert exact real shapes and reject the fabricated token. Commit.
- **K2 — Real runner + enablement gate.** Implement real `KeepassCliRunner` with `execFileSync`, timeout, `windowsHide`, no shell, redaction. Add opt-in enablement switch (config/env); default stays contract. Wire a public CLI caller behind the gate. Security tests for argv/env/redaction/gate-fail-closed. Commit.
- **K3 — Integration + docs truth.** Real keyfile-only read against `D:/npm-passkey-test-resources/npm-passkey-test.kdbx` with `test-db.keyfile` (entry `npm-test-placeholder`): version, summary, `-a Username -a URL`; negative: missing entry, wrong keyfile, protected attribute disabled. Tag evidence `Integration-tested (real local CLI/KDBX)` only for real observations; default contract stays `Contract only`. Update `docs/feature-status.md`, README, `docs/public-file-allowlist.txt` (add spec files). Commit.

## 6. Evidence labels

- Real local CLI/KDBX reads → `Integration-tested (real local CLI/KDBX)`, with source + timestamp.
- Injected fake/recording contract → `Contract only`; never "real".
- Passkey signing / stdin password / YubiKey / Registry / OIDC → `PENDING` or `BLOCKED`, explicitly.

## 7. Completion standard

Public user can opt in to the real adapter and read fields from the isolated keyfile-only KDBX via the real `keepassxc-cli`; security invariants proven by tests; evidence honestly layered; full local gate green; mandatory OCR gate passed with verified coverage; independent review `Ready to merge`. No real npm / Registry / OIDC / Passkey claim is made.
