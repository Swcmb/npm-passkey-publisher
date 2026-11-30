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

### Real end-to-end run (2026-11-30, verifiable)

First real passkey-gated publish through this pipeline. Package:
`dsh-session-json-exporter@1.0.0`, from
`https://github.com/Swcmb/dsh-session-json-exporter`.

| Stage | Observed |
| --- | --- |
| `npm stage publish --tag latest --access public` | staged with id `bded0105-7ce8-41cd-8174-20a5b0798f6e`, shasum `341690537cc40b5cb477535bccb94d6f7846a567`, access `public` |
| Placeholder during staging | Registry exposed `0.0.0-stage` as `latest` — **never treat this as the target version** |
| `npm stage approve <id>` (piped, no TTY) | `EOTP` with `authUrl` / `doneUrl` **redacted to `***`**; throws immediately |
| `npm stage approve <id>` (real ConPTY) | full challenge printed: `https://www.npmjs.com/auth/cli/7ef0adb4-1a2a-4cd8-b39c-19c5b056224d`, then blocks on `Press ENTER to open in the browser...` |
| Browser | system Edge opened the authUrl; KeePassXC-Browser prompted; user confirmed the passkey in the desktop app |
| Result | `Staged package bded0105-... approved and published successfully.` exit 0 |
| Registry read-back | `version=1.0.0`, `dist-tags={"latest":"1.0.0"}`, `integrity=sha512-lMwuhBok4FheZ83InxsgEGBnJ5LEGmbjMGmhZ9PEhSKHdzaGASCkbqmgQ63rZL+diAZ/3cb1vJOSqTZzQDUdMw==` |
| Install verification | `npm install dsh-session-json-exporter@1.0.0` → `node_modules/.bin/dsh-session-json` present; ran it against a real V4 zstd session and exported 5 events |

Two mechanics worth recording, both confirmed against npm 11.19.1 source:

1. **npm requires a TTY for web OTP.** `lib/utils/auth.js` `otplease()` starts
   with `if (!process.stdin.isTTY || !process.stdout.isTTY) throw err`. In a
   pipe the `authUrl` never reaches a browser and the error message is redacted.
   This is exactly why `createRealNpmPtyRunner()` (node-pty + Worker + Atomics)
   exists; a plain `spawn` cannot complete this flow.
2. **The redaction is `@npmcli/redact`'s UUID matcher**, not a secret matcher.
   `redact()` applies `matchers.UUID.pattern` → `***`, and the authUrl path
   segment is a UUID. The URL is not a secret; it is one-time and bound to the
   pending stage action.

The staged→approve split matters: `stage publish` itself did **not** challenge
(tokens with write scope can stage), while `stage approve` **did**. Only the
approve step is real passkey evidence for this account.

## Part 2b — Wiring the ceremony into this tool's own CLI (`auth challenge`)

The broker, observer, browser adapter and provider existed, but nothing fed them
a challenge from a real npm run. `auth challenge -- <npm args>` closes that gap:
it runs the given npm command under a real streaming PTY, extracts the `authUrl`,
dispatches it to a system-installed Edge/Chrome (`createSystemBrowserPort`) and
lets npm poll its own `doneUrl`. Several defects surfaced and were fixed while
validating it against a real `npm stage reject`:

1. **`NO_CHALLENGE_REQUIRED` was reported as `FAILED`.** A read-only command
   (`npm stage view`) exits 0 without ever emitting a challenge. The old state
   machine mapped "no challenge" to failure. It now distinguishes
   `npm exit 0 + no challenge` → `NO_CHALLENGE_REQUIRED` (success) from
   `npm exit≠0 + no challenge` → `FAILED`.
2. **The CLI hung after npm finished / then crashed on timeout.** Two separate
   Windows ConPTY problems: (a) the conout socket kept the event loop alive
   after npm exited, so a clean run only stopped via an outer `timeout`; and
   (b) on the timeout path the child was killed **twice** (timer handler and
   `finish()`), and a double-kill of the ConPTY handle crashes the parent with
   `Error: AttachConsole failed` (native `process.exit(127)`, no rendered
   output). Fixed by performing a **single** kill (only in `finish()` when
   `timedOut`), never force-killing a cleanly-exited child, and arming an
   `unref`'d force-exit timer in the CLI for the rare lingering-handle case.
3. **Dispatch keyed on a `doneUrl` npm never prints.** The first extractor
   required an `authUrl`/`doneUrl` pair, but npm's `webAuthOpener` polls
   `doneUrl` *internally* and only echoes `authUrl` to the terminal
   (npm-profile lib/index.js). Requiring the pair meant the browser was never
   dispatched and npm blocked until the timeout. `ObservedChallenge.doneUrl` is
   now optional and dispatch keys off `authUrl` alone.
4. **npm blocked on its interactive `Press ENTER to open in the browser...`
   prompt.** `openUrlPrompt` only returns early when `config.get('browser')` is
   the **boolean** `false`; the env form `npm_config_browser=false` parses to the
   **string** `"false"` (browser's type includes String, verified via
   `npm config list --json`) and therefore still prompts. Only the argv form
   `--browser=false` coerces to boolean `false`. The runner now injects
   `--browser=false` as an argument when it is the one opening the browser, so
   npm returns immediately while `webAuthOpener` keeps polling in parallel and
   `otplease()` still proceeds because stdin/stdout remain real TTYs.
5. **`useConptyDll: true`** is passed to the spawn: it selects node-pty's ConPTY
   DLL teardown path, whose kill does not fork a console-list helper that calls
   `AttachConsole` (that helper crashed the parent with `Error: AttachConsole
   failed` when the classic path was force-killed).
6. **tsx is not a usable runtime for the real ceremony.** Driving the PTY runner
   under `tsx` (the dev `npm run cli` path) aborts the process (`exit 127`, an
   `AttachConsole failed`/native crash) once the 2FA output streams, even though
   the identical logic run as a plain compiled `.js` works. Run the real ceremony
   from the built binary (`npm run build && node dist/cli.js auth challenge -- …`)
   or the installed bin, never under `tsx`.

### First real run through the tool's own CLI (2026-11-30, REAL_SERVICE_VERIFIED)

Command: `npm run build && NPM_PASSKEY_REAL_CHALLENGE=1 NPM_PASSKEY_CHALLENGE_BROWSER=edge node dist/cli.js auth challenge -- stage reject 77598cd8-1e57-4dfe-9d3b-06099c024d66`.
This also performed the user-requested cleanup of the stale 2026-11-29 staged
package `npm-passkey-publisher-e2e-test`.

| Step | Observed |
| --- | --- |
| `state` / `browser` | `COMPLETED`; `browser.ok=true` dispatched to system Edge |
| Challenge | real `authUrl=https://www.npmjs.com/auth/cli/879b6006-…` (printed **unredacted** — real TTY) |
| Confirmation | user confirmed the passkey in the KeePassXC desktop app |
| npm result | `npm.exitCode=0`; npm printed `Staged package 77598cd8-… has been rejected.`; CLI exit 0 |
| Read-back | `auth challenge -- stage list` → `No staged packages found.` |

This is the first time the tool's **own** CLI (not the raw npm CLI) drove the full
real ceremony: streaming ConPTY observed the challenge, the system-browser port
dispatched it, the human confirmed the passkey, and npm's own `doneUrl` polling
returned the token and completed the reject.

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
