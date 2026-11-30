# SDD Plan — npm OTP Injection Bridge (Task 7a)

Spec: `project-context/specs/npm-otp-injection-spec.md`
Branch: `agent/task-7-npm-otp-injection` (from `agent/task-6-auth-broker-totp` @ `d517b4a`)
Base gate before start: lint/typecheck green on `d517b4a` (verified).

## Tasks (TDD)

### P0 — Independent spec review (DSH Step 4) — DONE
- Round 1 FAIL (2 Critical: worker did not publish output before META_OTP_SEEN; code echoed into stdout; 4 High) → all resolved → round 2 PASS.
- Round 2 new Medium/Low also resolved (detector bare-`otp` contradiction, exported layout for fake workers, CODE_LEN/READY store order, onExit final publish, terminate-once assertion).

### P1 — Failure tests (RED)
- New `test/unit/npm-otp-injection.test.ts`, `test/contract/npm-otp-injection-contract.test.ts`, `test/security/npm-otp-injection-security.test.ts`.
- Strict fake worker publishes raw output + META_LEN before META_OTP_SEEN, captures `term.write()`. Cover: two gates, one-shot, code scrub, gate bypass, replay, deadlock/timeout, secret hygiene, exported layout.
- Verify RED: tests fail because module missing.

### P2 — Implementation (GREEN)
- New `src/npm-otp-injection.ts`: `createNpmOtpInjectionRunner`, `OTP_SAB_LAYOUT`, default detector, eval'd worker with incremental SAB publish + setInterval code polling, main-thread short-slice `Atomics.wait` loop with source callback, code scrub, fail-closed policy.
- No change to `npm-pty-runner.ts`, `auth-broker.ts`, `challenge-router.ts`, `npm-exec.ts`, or public CLI/help/catalog.
- Verify GREEN: targeted tests pass; then full 11-gate.

### P3 — Docs truth + allowlist
- `docs/public-file-allowlist.txt` += spec + plan + `src/npm-otp-injection.ts` + 3 test files.
- `docs/feature-status.md`: add row "npm OTP injection bridge — contract/unit/security tested; live npm 2FA PENDING".
- `devnotes/DEVNOTES.md`: local note with SAB protocol and contract-only assumptions.
- Verify: `check:public-hygiene` + `check:license` exit 0; docs-truth unchanged zones byte-identical.

### P4 — Review + commit
- Independent OCR review (Non-DSH Delegation Mode) over workspace changes.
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
- Real npm 2FA ceremony with a live account, real prompt observation, and explicit user authorization.
- Passkey/WebAuthn bridge: browser launcher + credential injection + real challenge PoC.
- Public CLI / production wiring of the broker automation flags (currently all-false in `runNpmExec`).
- Registry writes / Stage / Trust / OIDC.
