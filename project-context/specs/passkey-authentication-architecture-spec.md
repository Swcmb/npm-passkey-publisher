# Passkey Authentication Architecture Spec (2026-11-30)

## 1. Source of truth for this direction

User-confirmed facts (2026-11-30):

- npm 2FA is Security Key / WebAuthn based. npm stopped opening new TOTP enrolments and is phasing out existing TOTP. Passkey-only accounts receive a Web OTP challenge (`authUrl` / `doneUrl`), not a six-digit TOTP.
- KeePassXC 2.8.0 provides passkeys through KeePassXC-Browser Extension with `Enable Passkeys` on.
- KeePassXC shows a confirmation window on passkey login. **There is no official headless passkey signing API.**
- TOTP provider / OTP-injection bridge already in this repo are NOT valid live 2FA for passkey-only npm accounts. They remain code-level artifacts with an explicit scope note.

Consequence: acceptance MUST use a real npm account and a real KeePassXC passkey. Mock signatures, virtual authenticators, and TOTP cannot substitute.

## 2. Required architecture (user-defined module names)

```
npm CLI            -> triggers WebAuthn challenge, obtains authUrl
Edge / Chromium    -> real browser loads the npm auth page
KeePassXC-Browser  -> takes over the WebAuthn passkey request
KeePassXC Desktop  -> user selects passkey from KDBX and signs (confirmation window)
npm CLI            -> receives token, resumes publish / approve / verify
```

Five modules:

| Module | File | Role | Signing capability |
|---|---|---|---|
| `NpmChallengeObserver` | `src/npm-challenge-observer.ts` | Observe and validate a real npm Web OTP challenge; origin / RP ID / freshness fail-closed | none |
| `BrowserAuthAdapter` | `src/browser-auth-adapter.ts` | Drive a system-installed Chrome/Edge to load the auth URL; hand WebAuthn to KeePassXC-Browser | none (browser transport only) |
| `KeePassXCPasskeyProvider` | `src/keepassxc-passkey-provider.ts` | Represent the real KDBX passkey credential source and its confirmation gate | **browser-extension only**; no programmatic signing API |
| `WindowsUIAutomationAdapter` | `src/windows-ui-automation-adapter.ts` | **Optional experiment**: automate the KeePassXC confirmation window via Windows UI Automation | automates a confirmation click, NOT a KeePassXC signing API |
| `AuthenticationBroker` | `src/authentication-broker.ts` | Orchestrate challenge -> browser -> provider confirmation -> result -> npm resume; state + recovery | none (orchestration only) |

## 3. Non-negotiable evidence boundaries

1. `WindowsUIAutomationAdapter` must be labelled `experimental`, `weakensHumanConfirmation`, and `notOfficialKeePassApi`. It is OFF by default. Step 5 of the proposed flow (operating the confirmation window) weakens the human-confirmation security guarantee, and is subject to DB lock, OS authentication, and desktop-session limits. It is never described as official headless signing.
2. Real-service verification requires `gateId`, `status`, `evidenceSource`, `observedAt`, `version`, `verificationCommand`, `exitCodeMapping`, `blocks`.
3. Until a real npm challenge and real KeePassXC passkey are observed, all five modules stay `CONTRACT_TESTED` / `REAL_SERVICE_PENDING`. No result may claim `REAL_SERVICE_VERIFIED`.
4. Only system-installed Chrome/Edge. Bundled Chromium is rejected.
5. No secret material (private key, KDBX password/keyfile content, token) may appear in logs, errors, results, or tests.

## 4. Module contracts (minimal, injectable, fail-closed)

Every module follows the same shape:

- Pure constructor with injected dependencies; no module-level side effects.
- Every external effect (browser launch, clipboard, file read, UIA action) is behind an injected port.
- Default ports fail closed (return `BLOCKED` / `NEEDS_USER_ACTION`), never a silent success.
- Results carry an explicit `evidence` discriminator: `contract-only` vs `real-service`.

The AuthenticationBroker state machine:

```
IDLE -> CHALLENGE_OBSERVED -> BROWSER_DISPATCHED -> AWAITING_CONFIRMATION
     -> WEBOTP_RECEIVED -> RESUMING_NPM -> COMPLETED
                      \-> REJECTED / TIMEOUT / ERROR (terminal, no silent retry)
```

## 5. Status targets

| Module | Local target | Real-service target |
|---|---|---|
| NpmChallengeObserver | CONTRACT_TESTED | REAL_SERVICE_PENDING |
| BrowserAuthAdapter | INTEGRATION_TESTED (real Edge, faked RP page) | REAL_SERVICE_PENDING |
| KeePassXCPasskeyProvider | CONTRACT_TESTED | BLOCKED_BY_USER_AUTHORIZATION (needs real KDBX entry + manual confirm) |
| WindowsUIAutomationAdapter | CONTRACT_TESTED (experimental, disabled) | REAL_SERVICE_PENDING |
| AuthenticationBroker | CONTRACT_TESTED | REAL_SERVICE_PENDING |
