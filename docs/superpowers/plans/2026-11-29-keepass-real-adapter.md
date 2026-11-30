# KeePassXC Real Adapter (Task 6) Implementation Plan

> Branch: `feat/keepass-real-adapter` (from `origin/main` @ `a841b70`)
> Spec: `project-context/specs/keepass-real-adapter-spec.md` (independent review VERDICT: PASS, 2026-11-29)
> Global spec: `project-context/specs/production-implementation-spec.md` §6.2
> Method: `/subagent-driven-development` — one task at a time; implementer → task reviewer → mandatory OCR gate → commit → push.

## Global constraints
- Node 24.22.2 / npm 11.19.1 at `D:/ProgramFiles/node24/node-v24.22.2-win-x64` (prepend to PATH).
- Real resources (isolated): `D:/npm-passkey-test-resources/npm-passkey-test.kdbx` + `test-db.keyfile`, entry `npm-test-placeholder` (keyfile-only, no master password).
- Real `keepassxc-cli 2.8.0`; verified shapes: `show -k <kf> --no-password <db> <entry>` (summary), `-a <attr>` (repeatable, case-insensitive, may leak protected fields), `--version`.
- Never claim Contract/Recording as real. Real local CLI/KDBX reads → `Integration-tested (real local CLI/KDBX)` with source + timestamp.
- Conventional Commits with `[AI]` marker. Explicit `git add -- <files>`; never `git add -A`. Update PLAN.md after each commit.

---

## K1 — Correct argv shape + allowlist + protected-field denylist

**Files:** `src/keepass-adapter.ts`, `test/contract/keepass-adapter.test.ts`

**Steps:**
1. In `src/keepass-adapter.ts:96-99` `ALLOWED_ARGV`: remove `--no-interactive` and bare `version`; add `-k`, `--key-file`, `--no-password`, `-a`, `--attributes`, `-q`, `--quiet`.
2. In `inspectEntry` `showArgv` construction (`:249-254`): build `['show', ...]` with `-k <keyfile>`, `--no-password`, then `-a <name>` per logical field. Logical names `--username/--url/--notes` (and `username`/`url`/`notes` forms) MUST be translated to `-a <name>` — never forwarded as argv tokens. `Password` and all protected/secret attribute names MUST be rejected with exit 3 (policy block) before any CLI call via a denylist; add a comment that `redact()` only covers known secret formats and cannot mask arbitrary DB passwords.
3. Add keyfile path support: extend `KeepassRoot` with optional `keyfilePath?: string`; when present and operation !== 'version', include `-k <keyfilePath> --no-password`. Keep the existing `securePrompt` requirement for password-bearing mode.
4. Contract tests `test/contract/keepass-adapter.test.ts`:
   - Assert exact new argv shape for version and entry-metadata (keyfile mode).
   - Assert `--no-interactive` is rejected.
   - Assert bare `version`/`--username`/`--url`/`--notes` as argv tokens are rejected.
   - Assert logical field read translates to `-a Username`/`-a URL`.
   - Assert `-a Password` (and case variants) → policy block exit 3, no CLI call, no plaintext in error.

**Verification:** `npm run test:contract && npm run test:security && npm run lint && npm run typecheck`
**Done:** tests green, diff reviewed clean, committed + pushed, PLAN.md updated.

---

## K2 — Real runner + enablement gate

**Files:** new `src/keepass-real-cli.ts`; `src/commands.ts`; `src/config.ts`; `src/cli.ts`; `test/unit/keepass-real-cli.test.ts`; `test/security/keepass-real-cli-security.test.ts`

**Steps:**
1. Create `createRealKeepassCliRunner(): KeepassCliRunner` in `src/keepass-real-cli.ts`: use `execFileSync(cliPath, [...argv], { encoding:'utf8', timeout:5000, windowsHide:true, env:{} })` — NO `shell:true`. Map result to `{ stdout, stderr, exitCode }`; on error capture stdout/stderr/exitCode where available. Redact output via `redact()`. Never mutate global/user config.
2. Add opt-in enablement: `Config.keepassRealAdapter?: boolean` (default undefined/off) in `src/config.ts` with ALLOWED_KEYS/serialization; read from config only in the parent; the boolean MUST NOT be forwarded into child `env:{}`.
3. Wire a public CLI caller in `src/commands.ts`/`src/cli.ts` behind the gate: when `keepassRealAdapter === true`, build a `KeepassRequest` with real runner + `KeepassRoot` (databasePath, entryReference, keyfilePath from config/env); otherwise keep existing contract behavior. Skip `securePrompt` in keyfile-only mode.
4. Unit tests: real runner constructs exact argv, no shell, env:{}; gate off → contract path; gate on → real path; gate failure → fail-closed (no fake fallback).
5. Security tests: no secret in argv/env/result; enablement flag not forwarded to child env; redaction; denylist still enforced at the real boundary.

**Verification:** `npm run test:unit && npm run test:security && npm run test:contract && npm run lint && npm run typecheck`
**Done:** tests green, committed + pushed, PLAN.md updated.

---

## K3 — Integration + docs truth

**Files:** `test/integration/keepass-real.integration.test.ts`, `docs/feature-status.md`, `README.md`, `docs/public-file-allowlist.txt`, `project-context/specs/production-implementation-spec.md` (§6.2 line 84)

**Steps:**
1. Integration test with real isolated KDBX (skipped if resources absent): version, summary read, `-a Username -a URL` → `test-user` / URL; negatives: missing entry, wrong keyfile, protected-attribute disabled, and `-a Password` plaintext leak blocked with no plaintext in result. Assert evidence source + timestamp. Tag `Integration-tested (real local CLI/KDBX)`.
2. Update `docs/feature-status.md`: KeePassXC row from `Contract only` to `Integration-tested (real local CLI/KDBX, keyfile-only read)` with remaining work (password-bearing DB stdin path, Passkey signing still PENDING).
3. Update README capability statement likewise; add both spec files to `docs/public-file-allowlist.txt`.
4. Revise global spec §6.2 line 84: remove fabricated `--no-interactive`; note keyfile-only narrowing (no stdin/prompt for this task).

**Verification:** `npm run test:integration && npm run test:contract && npm run test:phase-gates && npm run check:public-hygiene && npm run check:license && npm run lint && npm run typecheck`, plus full 11-command gate before final commit.
**Done:** all gates green, committed + pushed, PLAN.md updated.

---

## Final
- Mandatory OCR gate (Non-DSH Delegation Mode) per task + whole-branch.
- Independent final whole-branch review → `Ready to merge`.
- Update PLAN.md + progress ledger; report head/push status; await user authorization for PR/merge.
