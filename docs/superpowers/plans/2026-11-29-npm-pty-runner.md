# SDD Plan — Real npm PTY Runner (Task 5)

Spec: `project-context/specs/npm-pty-runner-spec.md`
Branch: `agent/task-5-npm-pty-runner` (from origin/main @ a841b70)
Base gate before start: full 11-gate green on a841b70.

## Tasks (TDD)

### P1 — Failure tests (RED)
- New `test/contract/npm-pty-runner-contract.test.ts`, `test/security/npm-pty-runner-security.test.ts`, `test/unit/npm-pty-runner.test.ts`.
- Use a strict fake PTY (injected) — no real child process in tests. Cover: argv-array/no-shell, populated env, ANSI strip, exit passthrough, policy-block on unsafe options, secret rejection with zero spawn, env:{} injection, timeout→kill, importable without node-pty.
- Verify RED: tests fail because module missing.

### P2 — Implementation (GREEN)
- Add `node-pty@1.1.0` to `dependencies`; lockfile updated.
- New `src/npm-pty-runner.ts`: `createRealNpmPtyRunner(options)` → `NpmProcessRunner`. Lazy/guarded node-pty import; injectable `spawn`; opt-in only, never default; fail-closed policy checks; argv array; populated env; ANSI/OSC strip; timeout+kill; exit code passthrough; redaction.
- No CLI/help/catalog changes; `NpmExecLauncher` type untouched.
- Verify GREEN: targeted tests pass; then full 11-gate.

### P3 — Docs truth + allowlist
- `docs/public-file-allowlist.txt` += new spec + plan + new src file (tracked files).
- `docs/feature-status.md`: add row "npm PTY runner — opt-in real local boundary, Provider auth PENDING".
- `devnotes/DEVNOTES.md`: local note with verified env facts + allowScripts caveat.
- Verify: `check:public-hygiene` + `check:license` exit 0; docs-truth unchanged zones byte-identical.

### P4 — Review + commit
- Independent OCR review (Non-DSH Delegation Mode) over full range a841b70..HEAD.
- Resolve Critical/High; rerun gates + OCR.
- Local commit(s) per `ai-git-workflow`. **No push/PR/merge without explicit user authorization.**

## Verification commands (Node 24)
```
export PATH="/d/ProgramFiles/node24/node-v24.22.2-win-x64:$PATH"
npm run lint && npm run typecheck
npm run test:unit && npm run test:contract && npm run test:integration
npm run test:security && npm run test:webauthn:contract && npm run test:phase-gates && npm run test:e2e
npm run check:license && npm run check:public-hygiene
```

## Deferred to later tasks (do NOT implement here)
- Provider automation (Broker): TOTP/Web OTP routing to npm challenges.
- Passkey/WebAuthn bridge: browser launcher + credential injection + real challenge PoC.
- npm config mutation / global config access: forbidden at this boundary.
- CI / Registry writes / Stage / Trust: blocked by external resources + user authorization.
