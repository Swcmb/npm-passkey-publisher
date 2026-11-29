# SDD Plan — WebAuthn Headless PoC (Task 8)

Spec: `project-context/specs/webauthn-headless-poc-spec.md` (independent review: round 1 不通过 → round 2 条件通过 → round 3 VERDICT: PASS)
Branch: `agent/task-8-webauthn-headless-poc` (from `agent/task-7-npm-otp-injection` @ `3afa434`)
Base gate before start: full 11-gate green on `3afa434` (verified 2026-11-29).

## Tasks (TDD)

### P0 — Independent spec review (DSH Step 4) — DONE
- Round 1 不通过: 4 High (redact() cannot mask URL/PEM; unverified KeePassXC PEM format hardened as a rule; replay has/add TOCTOU + optional seenChallenges fail-open; feature gate "byte-equal" on object + omission fail-open) + 7 Medium + 2 Low.
- Round 2 条件通过: 4 new findings (gate AbortSignal + soft-timeout; decision→exitCode map; argv 3-token floor; rpId suffix only on authUrl) → all resolved.
- Round 3 VERDICT: PASS. One Low wording ambiguity in §5.7 fixed in the final pass.

### P1 — Failure tests (RED)
- New files, exact paths mapped to package.json scripts:
  - `test/unit/webauthn-headless-poc.test.ts` (`test:unit`)
  - `test/contract/webauthn-headless-poc-contract.test.ts` (`test:contract`)
  - `test/security/webauthn-headless-poc-security.test.ts` (`test:security`)
- Cover per spec §7: launcher argv/allowlist/userinfo/enum reasons; challenge pair validation + normalized distinctness + F6 left untouched; synthetic PKCS#8 + SEC1→PKCS#8 DER vectors + SPKI derivation + malformed/empty/rpId cases; fake factory/gate order (seed→install→navigate→close); async gate true/false/throw/timeout + signal.aborted; feature-state default + enablement rejection; replay `add()` before first await via fake seen-set; cleanup-error override with simultaneous throws; no polling implementation symbols (reverse assertion); secret hygiene (no key/credentialId/userHandle/URL in reasons/results); writes:0 on all decisions.
- Verify RED: all 3 files fail with `ERR_MODULE_NOT_FOUND` because the module is absent.

### P2 — Implementation (GREEN)
- New `src/webauthn-headless-poc.ts` only. Imports from `webauthn-bridge.ts`: `DEFAULT_WEBAUTHN_FEATURE_STATE`, `WebAuthnFeatureState`, `WebAuthnSeenChallenges`, `WEBAUTHN_CONTRACT`, `challengeFingerprint`? (NO — that is module-private; implement a local sha256 fingerprint). Uses `node:crypto` for PEM/base64url/DER and SHA-256. Uses `EXIT_CODES` from `src/exit-codes.ts`.
- Exports per spec §4: `LauncherInvocation`, `ParsedLauncherUrl`, `LauncherRejectReason`, `NPM_LAUNCHER_ALLOWED_ORIGINS`, `parseLauncherInvocation`, `WebOtpChallenge`, `ChallengeRejectReason`, `ChallengeObservation`, `observeWebOtpChallenge`, `KeePassPasskeyFields`, `PlaywrightCredentialSeed`, `CredentialAdaptRejectReason`, `CredentialAdaptResult`, `adaptPasskeyCredential`, `HeadlessBrowserProfile`, `HeadlessBrowserSession`, `HeadlessBrowserFactory`, `ManualConfirmRequest`, `ManualConfirmGate`, `HeadlessCeremonyRequest`, `HeadlessCeremonyDeps`, `HeadlessCeremonyResult`, `runHeadlessCeremony`.
- Fail-closed everywhere: fixed-enum reasons, no interpolated input, feature gate default-safe, atomic replay add, async timeout-bounded manual gate, cleanup-error override, decision→exitCode map (§4.5).
- No change to `webauthn-bridge.ts`, `npm-exec.ts`, `challenge-router.ts`, `auth-broker.ts`, `npm-pty-runner.ts`, `src/exit-codes.ts`, or any public CLI/help/catalog string. No Playwright dependency added.
- Verify GREEN: targeted tests pass; then full 11-gate.

### P3 — Docs truth + allowlist
- `docs/public-file-allowlist.txt` += spec + this plan + `src/webauthn-headless-poc.ts` + 3 test files. **Add allowlist entries in the SAME `git add` batch as the new files** (avoids the stale-allowlist gate failure seen in earlier tasks).
- `docs/feature-status.md`: add row — launcher parsing/challenge observation/adaptation/orchestration = contract/unit/security tested; real Playwright/npm WebAuthn = PENDING; real KeePassXC passkey read = BLOCKED.
- `devnotes/DEVNOTES.md`: local note with the npm `otplease`/`webAuthOpener`/`npm_config_browser` facts (with source references) and all contract-only assumptions (allowlist origins, PEM format, argv shell-append).
- `PLAN.md`: add Task 8 section with evidence labels, commit/push/PR status.
- Verify: `check:public-hygiene` + `check:license` exit 0; allowlist missing=0/stale=0; docs-truth locked zones byte-identical.

### P4 — Review + commit
- Independent OCR review (Non-DSH Delegation Mode, local `ocr` CLI) over the genuine reviewables (`src/webauthn-headless-poc.ts` + the 3 test files if not excluded); evidence file under `.superpowers/sdd/cce/`.
- Resolve any Critical/High; self-review Medium/Low; rerun gates + OCR.
- Verify full 11-gate green again after any fix.
- Local commit(s) per Conventional Commits + `[AI]` marker. **No push/PR/merge without explicit user authorization** (Prompt.md §2.1).

## Verification commands (Node 24)
```
export PATH="/d/ProgramFiles/node24/node-v24.22.2-win-x64:$PATH"
npm run lint && npm run typecheck
npm run test:unit && npm run test:contract && npm run test:integration
npm run test:security && npm run test:webauthn:contract && npm run test:phase-gates && npm run test:e2e
npm run check:license && npm run check:public-hygiene
```

## Deferred to later tasks (do NOT implement here)
- Real Playwright/Chromium install and headless WebAuthn assertion (needs explicit dependency authorization).
- Real npm EOTP challenge, real `authUrl` open, `doneUrl` polling, token retry (needs maintainer-run real-service test on isolated account + explicit authorization).
- Real KeePassXC passkey read (test KDBX has no passkey entry; user accepted manual confirmation).
- Public CLI / production wiring of broker automation flags (all-false in `runNpmExec`).
- Registry writes / Stage / Trust / OIDC.

## Rollback considerations
- All new files are isolated; delete the module + 3 tests + revert doc/allowlist edits to roll back this task cleanly. No existing source is modified, so no cross-branch merge conflict beyond additive doc rows.
