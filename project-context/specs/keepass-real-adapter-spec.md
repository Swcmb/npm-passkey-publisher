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
| Attribute read (case-insensitive) | `show -k <keyfile> --no-password -a username <db> <entry>` | `test-user` — attribute names are case-insensitive |
| Protected-field leak vector | `show -k <keyfile> --no-password -a Password <db> <entry>` (no `-s`) | Returns **plaintext** password (24 chars), byte-identical to `-s` output; summary shows `Password: PROTECTED` |
| Invalid bare command | `keepassxc-cli version` | Rejected: `无效命令 version` (the bare token `version` is not a command) |

Real `show` options accepted by 2.8.0: `-q/--quiet`, `-k/--key-file <path>`, `--no-password`, `-y/--yubikey`, `-t/--totp`, `-a/--attributes <attr>` (repeatable), `-s/--show-protected`, `--all`, `--show-attachments`, `-?/-h/--help`. Positional arguments: `database`, `entry`. Attribute names are case-insensitive and `-a` may name protected fields (e.g. `Password`) even **without** `-s`, returning them in clear text.

**Consequences (authoritative for this task):**
- `--no-interactive` is fabricated for `show`/`open` and MUST be removed everywhere it is constructed or allowlisted. The bare token `version` is likewise an invalid command and MUST be removed from the allowlist (only `--version` is valid).
- `--notes`, `--username`, `--url` are logical attribute *names*, not standalone flags. The adapter MUST translate them to `-a <name>`. These tokens MUST NOT be forwarded to the CLI as argv values — real `show` rejects them as unknown options.
- The isolated test DB is **keyfile-only** (created with `--no-password -k <keyfile>`; entry `npm-test-placeholder`). It has no master password, so the real runner MUST support `-k <keyfile> --no-password` and MUST NOT require a stdin password for this DB. The existing `securePrompt` requirement at `src/keepass-adapter.ts:186` MUST be skipped in keyfile-only mode and retained for any password-bearing mode. A stdin password path is out of scope for this task (strict fake forbids stdin; no password-bearing DB is in scope).
- **Protected-field denylist (H1):** `-a <attribute>` returns protected fields in clear text even without `-s` (observed: `-a Password` → plaintext). `redact()` only matches known API-key formats and does NOT cover arbitrary DB passwords. The adapter MUST enforce a denylist of protected attribute names (at minimum `Password`, plus all protected/secret fields) and reject them with a policy-block (exit 3) **before** any CLI call. Rendered summary output MUST be checked so `PROTECTED` is preserved, not a plaintext value.
- Protected-attribute / passkey-attribute reads remain disabled unless an explicitly documented, separately authorized experiment opt-in is set; they are never described as a stable signing API.

**Delta vs global spec §6.2 (explicit reconciliation, H2/M3):**
- §6.2's argv allowlist contains the fabricated `--no-interactive`; this spec supersedes that item and §6.2 MUST be revised to drop it (tracked as a docs-fix in K3).
- §6.2 requires a stdin "controlled pipe" when the CLI needs it and a mandatory interactive unlock prompt. For this task's **keyfile-only** DB, the CLI needs neither; this scope narrows §6.2 to "no stdin, no prompt" and does NOT weaken any secret-persistence invariant. A future password-bearing DB must reintroduce the §6.2 secure-prompt path under its own authorized gate.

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
4. Output MUST pass through `redact()` AND a protected-field denylist check; `redact()` alone is insufficient (it matches only known secret formats, not arbitrary DB passwords). exit codes mapped per global contract (0 success, 1 operational, 2 usage, 3 policy block, 4 user action / PENDING).
5. Keyfile-only DB: no password is required; the runner MUST NOT invent or prompt for one. The `securePrompt` requirement is skipped in keyfile-only mode and retained for password-bearing mode.
6. Real adapter is opt-in only; default CLI behavior is unchanged (contract/recording). Failure to enable must fail closed, never silently fall back to a fake that claims real results. The enablement switch is read only by the parent process and MUST NOT be forwarded into the child `env:{}`.
7. Keyfile path MUST be carried in an explicit adapter field (e.g. `KeepassRoot.keyfilePath`), not smuggled through caller `argv`/`env`, and MUST be redacted from returned text if it fails the safe-detail pattern.

## 5. Tasks (SDD units)

Each task is independently verifiable; run its tests, review diff, commit, push, update `PLAN.md`.

- **K1 — Correct argv shape + allowlist + protected-field denylist.** Remove `--no-interactive` and the invalid bare token `version`; add `-k/--key-file`, `--no-password`, `-a/--attributes`, `-q/--quiet` to allowlist; translate logical names `--username/--url/--notes` to `-a <name>` (never forward them as argv); keep `--version`. Add a protected-field denylist (at minimum `Password`) enforced to exit 3 before any CLI call, with an explicit note that `redact()` cannot cover arbitrary passwords. Update contract tests to assert exact real shapes, reject the fabricated token, and reject `-a Password`. Commit.
- **K2 — Real runner + enablement gate.** Implement real `KeepassCliRunner` with `execFileSync`, timeout, `windowsHide`, no `shell:true`, redaction. Skip the `securePrompt` requirement in keyfile-only mode; retain it for password-bearing mode. Add opt-in enablement switch (config/env) read only by the parent and never forwarded into child `env:{}`; default stays contract. Carry the keyfile path in an explicit adapter field (e.g. `KeepassRoot.keyfilePath`). Wire a public CLI caller behind the gate. Security tests for argv/env/redaction/gate-fail-closed. Commit.
- **K3 — Integration + docs truth.** Real keyfile-only read against `D:/npm-passkey-test-resources/npm-passkey-test.kdbx` with `test-db.keyfile` (entry `npm-test-placeholder`): version, summary, `-a Username -a URL`; negatives: missing entry, wrong keyfile, protected attribute disabled, and **`-a Password` plaintext leak must be blocked with no plaintext in the result**. Tag evidence `Integration-tested (real local CLI/KDBX)` only for real observations; default contract stays `Contract only`. Update `docs/feature-status.md`, README, `docs/public-file-allowlist.txt` (add spec files), and revise global spec §6.2 §84 (drop fabricated `--no-interactive`; note keyfile-only narrowing). Commit.

## 6. Evidence labels

- Real local CLI/KDBX reads → `Integration-tested (real local CLI/KDBX)`, with source + timestamp.
- Injected fake/recording contract → `Contract only`; never "real".
- Passkey signing / stdin password / YubiKey / Registry / OIDC → `PENDING` or `BLOCKED`, explicitly.

## 7. Completion standard

Public user can opt in to the real adapter and read fields from the isolated keyfile-only KDBX via the real `keepassxc-cli`; security invariants proven by tests; evidence honestly layered; full local gate green; mandatory OCR gate passed with verified coverage; independent review `Ready to merge`. No real npm / Registry / OIDC / Passkey claim is made.
