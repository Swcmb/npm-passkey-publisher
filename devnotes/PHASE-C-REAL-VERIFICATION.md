# Phase C — Real-service verification runbook

This runbook turns the local, contract-tested authentication/publish boundaries
into a **real end-to-end** verification. Nothing here is automatic: every step
needs a real npm account, a real passkey, and explicit user authorization. The
tool never fabricates a passkey assertion, a 2FA token, a Registry write, or an
OIDC publish.

## Prerequisites the user must provide

| Item | Why | Notes |
| --- | --- | --- |
| npm account (passkey-only 2FA) | real WebAuthn challenge | `npm login` first; verify with `npm whoami` |
| `tfa.mode = auth-and-writes` | npm emits a WebAuthn challenge on write | `auth-only` never challenges `npm publish`/`npm stage publish` |
| Disposable npm package name | real Stage/publish write authorization | e.g. `npm-passkey-disposable-test` |
| Target version / dist-tag / visibility | deterministic read-back | e.g. `1.0.0` / `latest` / `public` |
| Test GitHub repo (owner/name) | OIDC Trusted Publisher | for the unattended route |
| KDBX path + passkey entry + unlock mode | real passkey read/sign | see below |
| Browser (Edge or Chrome) with KeePassXC-Browser | WebAuthn ceremony | `Enable Passkeys` on |

## Resolved prerequisites (2026-11-30)

Real values confirmed against live services, not assumptions:

| Item | Observed value |
| --- | --- |
| npm account | `ianwusb` (`npm whoami`), email verified |
| `tfa.mode` | `auth-and-writes` (changed by the user from `auth-only`) |
| Isolated KDBX | `.workbuddy/passkey-test/test-passkey.kdbx` + `test-db.keyfile` (keyfile-only) |
| Passkey entry | group `KeePassXC-Browser Passkeys`, title `npm（通行密钥）` |
| Entry UUID | `b21d4651-8a92-47b2-8ff8-03857cc95c48` |
| Entry RP ID attribute | `www.npmjs.com` (attribute `KPEX_PASSKEY_RELYING_PARTY`) |
| Browser | system **Edge**, KeePassXC-Browser paired |

### RP ID correction (code fix, not an environment workaround)

The contract constant was `rpId: 'npmjs.com'` (the registrable domain). The
passkey npm actually issued carries RP ID **`www.npmjs.com`** (the effective
host). Every real assertion therefore failed closed at the `rp-id-mismatch`
check. The constant is now `www.npmjs.com` in `WEBAUTHN_CONTRACT`,
`WEBAUTHN_EXPECTED`, and the auth self-test observation, with all contract,
unit, security, integration and webauthn-contract suites updated to match.

`NPM_LAUNCHER_ALLOWED_ORIGINS` was already `https://www.npmjs.com` /
`https://registry.npmjs.org` and needed no change; the two npmjs.com domains
are `.com` and `.org` respectively, so an RP ID of `www.npmjs.com` stays
consistent with the allowlisted auth origin.

## Part 1 — Isolated KeePassXC test database (created)

An isolated, keyfile-only test database was created for this verification:

```
.workbuddy/passkey-test/test-passkey.kdbx   # isolated DB (git-ignored)
.workbuddy/passkey-test/test-db.keyfile     # unlock keyfile (git-ignored)
```

Both are git-ignored and never committed. **A passkey entry cannot be created
with `keepassxc-cli`.** Passkey credentials are only written by the WebAuthn
*registration ceremony* handled by the KeePassXC-Browser extension. To add a
real passkey to this database:

1. Open `test-passkey.kdbx` in the KeePassXC desktop app (unlock with the
   keyfile `test-db.keyfile`).
2. In KeePassXC settings → Browser Integration, enable **Passkeys** (2.8.0+).
3. Register a passkey at the npm passkey setup page
   (https://www.npmjs.com/settings/<account>/profile → Security Key / Passkey).
   When KeePassXC-Browser prompts, save the credential into `test-passkey.kdbx`.
4. Record the entry title; that title is the `entryRef` the provider will use.

Plain (non-passkey) TOTP/password entries can be added with `keepassxc-cli add`,
but they are **not** acceptable passkey evidence for a passkey-only npm account.

## Part 2 — Passkey 2FA route (semi-automatic)

1. `npm login` (passkey-only account), confirm `npm whoami` prints the account.
2. Trigger a real `npm stage publish <tgz>` so npm emits a WebAuthn challenge
   (`authUrl` / `doneUrl`).
3. `NpmChallengeObserver` validates origin / RP ID / freshness; the
   `AuthenticationBroker` dispatches `authUrl` to the system Edge/Chrome; the
   KeePassXC-Browser extension asks the desktop app to confirm and sign; the
   broker polls `doneUrl` and hands the token back to the npm CLI.
4. The `WindowsUIAutomationAdapter` is optional and OFF by default; enabling it
   automates the KeePassXC confirmation dialog and **weakens human confirmation**
   — it is not an official KeePassXC headless signing API.

Success evidence: staged → `stage list/view` read-back shows the package; then
`stage approve` (still needs a passkey confirmation) → Registry read-back
(`npm view <pkg> version` + `dist.integrity`) matches the approved digest.

## Part 3 — OIDC Trusted Publisher route (unattended)

1. Generate the stage-only workflow with a caller-supplied reviewed full-SHA table:
   `NPM_PASSKEY_WORKFLOW_INPUT=<json> npm run cli -- workflow generate`.
2. Persist it to a bounded path (opt-in):
   `NPM_PASSKEY_WORKFLOW_WRITE=1 NPM_PASSKEY_WORKFLOW_PATH=.github/workflows/stage-publish.yml npm run cli -- workflow generate`.
3. In the test GitHub repo, configure npm Trusted Publisher for the workflow.
4. Push a tag/dispatch; the GitHub-hosted runner performs a stage-only OIDC
   publish (`npm stage publish --provenance`) with `id-token: write`.
5. Verify in the Registry that the version appears with provenance.

## Guardrails

- Real writes are limited to the authorized disposable package only.
- Every real external call is opt-in and labeled; the default CLI path stays
  fail-closed (`realServiceGate=PENDING`).
- Unknown/ambiguous outcomes are `UNKNOWN_OUTCOME`, never success, never retried.
