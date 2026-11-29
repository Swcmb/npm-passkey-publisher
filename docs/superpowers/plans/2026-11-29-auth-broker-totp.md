# SDD Plan — Authentication Broker: KeePassXC TOTP Provider (Task 6b)

Spec: `project-context/specs/auth-broker-totp-spec.md`
Branch: `agent/task-6-auth-broker-totp` (from `feat/keepass-real-adapter` @ `8083e4a` + cherry-picked Task 5 @ `3966be7`)
Base gate before start: full 11-gate green on `3966be7` (verified: lint/typecheck OK, allowlist 2/0, unit 352, contract 189, integration 25, security 174).

## Tasks (TDD)

### P0 — Independent spec review (DSH Step 4)
- Dispatch an independent reviewer over `project-context/specs/auth-broker-totp-spec.md`.
- Resolve all Critical/High before implementation; record verdict in `.superpowers/sdd/cce/`.

### P1 — Failure tests (RED)
- New `test/unit/auth-broker.test.ts`, `test/contract/auth-broker-contract.test.ts`, `test/security/auth-broker-security.test.ts`.
- RFC 6238 Appendix B vectors; fake KeePassXC CLI returns a known base32 seed; verifiedTotp gate; secret hygiene sentinels.
- Verify RED: tests fail because module missing.

### P2 — Implementation (GREEN)
- New `src/auth-broker.ts`: `createKeePassTotpProvider`, `computeTotp`, `decodeBase32`, types from spec §3.
- Real RFC 6238 HMAC-SHA1/256/512 via `node:crypto`; base32 decoder; fail-closed gate; redaction; `asRouteDependency()` adapter.
- No change to `challenge-router.ts`, `auth.ts`, `npm-exec.ts`, or public CLI/help/catalog.
- Verify GREEN: targeted tests pass; then full 11-gate.

### P3 — Docs truth + allowlist
- `docs/public-file-allowlist.txt` += new spec + plan + `src/auth-broker.ts` + 3 test files (tracked files).
- `docs/feature-status.md`: add row "Auth Broker (TOTP) — real KeePassXC→RFC6238 code boundary, contract/unit/security tested; live npm 2FA PENDING"; update "Auth provider inventory" remaining work.
- `devnotes/DEVNOTES.md`: local note with RFC 6238 vectors and the PENDING live-ceremony boundary.
- Verify: `check:public-hygiene` + `check:license` exit 0; docs-truth unchanged zones byte-identical.

### P4 — Review + commit
- Independent OCR review (Non-DSH Delegation Mode) over full range `3966be7..HEAD`.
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
- PTY stdin writer + npm-output OTP challenge detector (live npm 2FA ceremony).
- Passkey/WebAuthn bridge: browser launcher + credential injection + real challenge PoC.
- Wiring `NpmExecBrokerAutomation` three booleans to a real broker path (needs ceremony driver).
- Registry writes / Stage / Trust / OIDC: blocked by external resources + user authorization.
