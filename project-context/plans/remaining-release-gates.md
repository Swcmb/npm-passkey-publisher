# Remaining Release Gates — User Authorization Checklist (P4 / P6)

> Status: **ACTION REQUIRED FROM USER**. No irreversible external write has
> been performed by the agent. The structural work is complete through P3.

## 1. What the agent has completed (no user authorization needed)

- P0: real read-only Registry reconciliation on `resume`.
- P1: human-gated batch write executor, dual-gated, zero public-CLI writes.
- P2: explicit `publishMode: 'direct'` OIDC template opt-in, still PENDING/manual.
- P3: programmatic read-only Trust discovery seam, FR-19 revoke blocked.
- All 11 gates green after each stage; OCR delegation review applied.
- `project-context/specs/uia-automation-decision-record.md`: P5 decision input.

## 2. P4 — New-package bootstrap (user executes)

These steps require a real npm account, a disposable package, KeePassXC, and a
human passkey. The agent can prepare commands and record results but cannot
perform them:

1. Confirm environment: `npm whoami`, passkey-only 2FA, disposable package
   availability, GitHub repo, system Edge/Chrome, KDBX/keyfile.
2. Real first Stage publish via `auth challenge -- stage publish …` (human
   KeePassXC confirmation). Record the placeholder version; do not treat it as
   a release.
3. Real Trusted Publisher creation via `auth challenge -- trust github …` (or
   npmjs.com manual flow). Record the Trust id.
4. OIDC workflow: user supplies the reviewed full-SHA action table, chooses a
   safe `.github/workflows/*.yml` path, pushes to GitHub, and triggers a run.
5. First release: either Stage-first (user confirms `npm stage approve <id>`
   with a passkey) or the P2 direct template (requires publish-capable Trust
   and a user-authorized hosted run).
6. Registry read-back of version / dist-tag / integrity, then update
   `docs/phase-gates.md` with the real evidence.
7. Trust cleanup, if any, is a MANUAL user action under FR-19.

## 3. P6 — Production distribution (user decides and executes)

### Structural work already in place
- `bin`, `files`, `build`/`prepack`, pinned Node/npm engines, distribution
  contract tests, `npm pack` / local / global install records, CI on Linux and
  Windows.

### User decisions required
1. Package name/semver starting version, dist-tag policy, release timing,
   account and channel, stage-first vs direct.
2. Whether to flip `package.json.private` from `true` to `false`. The
   distribution contract test intentionally requires `true` until the user
   authorizes public release.
3. Version compatibility and exact-engines policy; what breaking changes are
   allowed; when or whether to unpublish/deprecate.
4. macOS: add `macos-latest` CI matrix and a repeatable pack/install/CLI smoke
   gate; real macOS KeePassXC/browser verification requires a real macOS
   runner or machine and a user-authorized disposable account.

### Irreversible external writes (agent will not perform)
- `npm publish` / making the package public.
- Changing Trust from stage-only to publish-capable in the real npm registry.
- Pushing a release workflow/tag/dispatch that can publish.

## 4. What to tell the agent when ready

- For P5: "accept the default-off recommendation" or provide the threat-model
  and authorization-model inputs from
  `project-context/specs/uia-automation-decision-record.md` sections 3–4.
- For P4/P6: name the disposable package, version/channel, the chosen publish
  route, and state that the user will execute the real npm/GitHub steps and
  provide the outputs for phase-gate evidence. The agent can then prepare the
  exact commands, runbooks, and evidence templates.
