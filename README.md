SPDX-License-Identifier: GPL-3.0-or-later

# npm-passkey-publisher

CLI-first open-source npm authentication broker and release orchestrator.

This repository is at the public-safe scaffold stage. Authentication, browser,
KeePassXC, and publishing behavior are deliberately out of scope until later tasks.

## KeePassXC adapter boundary

`src/keepass-adapter.ts` is a pure, injectable read-only adapter for later authentication
tasks; it is not a CLI command and does not probe a live database. Callers inject a
`KeePassCliRunner` that records argv/environment, and unlock input is obtained only
from an injected `securePrompt()` callback. Callers MUST inject an approved TTY
`readPassword`-style mechanism that is masked and explicitly documented; no such
implementation is provided by this scaffold. The secret is held in memory for the
operation only and is never written to argv, child environment, stdin, config, manifests, logs, temp files,
state, or the returned result. Secret-bearing argv/env flags are rejected before the CLI
runner is called (exit 3); without a secure prompt the adapter returns
`NEEDS_USER_ACTION` (exit 4). TOTP and protected-attribute reads are disabled unless the
fake-CLI contract explicitly verifies them. Reading `KPEX_PASSKEY_PRIVATE_KEY_PEM` or
`KPEX_PASSKEY_CREDENTIAL_ID` is an unverified, read-only experiment behind
`unverifiedReadonlyExperiment` (default false) and is never used to select or authenticate
a provider. Live KeePassXC behavior remains `PENDING` under a separate user-authorized
manual gate; contract results are mock results only.

## Toolchain baseline

Verified in this worktree: Node.js v24.22.2 and npm 11.19.1. The supported-version
matrix is pending evidence from a later task. Development uses `npm ci` with the
committed `package-lock.json`.

## Scripts

Run `npm run <script>` for `cli`, `lint`, `typecheck`, `test:unit`, `test:contract`,
`test:integration`, `test:security`, `test:webauthn:contract`, `test:phase-gates`,
`test:e2e`, `check:license`, `check:public-hygiene`, and `benchmark:doctor`.

## Public file allowlist

The explicit initial allowlist is in `docs/public-file-allowlist.txt`. Local agent rules, prompts, implementation source HTML, `.agents/`, machine-specific files, personal data, and secrets are excluded.

## Source notices

Hand-written source files must carry `SPDX-License-Identifier: GPL-3.0-or-later`.
See `docs/source-notice-template.txt` for the required header.

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).