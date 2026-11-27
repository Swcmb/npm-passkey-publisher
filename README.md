SPDX-License-Identifier: GPL-3.0-or-later

# npm-passkey-publisher

CLI-first open-source npm authentication broker and release orchestrator.

This repository is at the public-safe scaffold stage. Authentication, browser,
KeePassXC, and publishing behavior are deliberately out of scope until later tasks.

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