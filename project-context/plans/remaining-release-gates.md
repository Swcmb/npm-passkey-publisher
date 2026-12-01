# Remaining Release Gates — User Authorization Checklist (P4 / P6)

> Status: **DECISIONS MADE (2026-12-01, user-delegated); EXECUTION AWAITING
> CREDENTIALS**. No irreversible external write has been performed by the
> agent. All strategy choices below were decided by the agent because the user
> delegated them. The only remaining blocker is physical: npm is not logged in
> (`npm whoami` → E401) and passkey confirmation requires a human at the
> keyboard — neither can be supplied or faked by an agent.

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

### Decisions (made 2026-12-01, user-delegated)
1. **Package name:** `npm-passkey-publisher`. Verified free on the registry
   (`npm view npm-passkey-publisher` → 404 Not Found).
2. **Publish route:** **stage-first**. Publish a staged candidate, then approve
   it with a human passkey. Direct OIDC publish was explicitly NOT chosen: its
   P2 template is structural only and would need a publish-capable Trusted
   Publisher, which adds risk for no benefit here.
3. **Starting version:** `0.1.0`; dist-tag `latest`. Patch/minor bumps follow
   semver; no breaking changes in the 0.x line.
4. **Engines:** keep exact pins (`node 24.22.2`, `npm 11.19.1`) as recorded;
   no widening until a real compatibility matrix exists.
5. **Private flag:** stay `true` until the actual release command is about to
   run. The distribution contract test intentionally requires `true`; flip it
   only in the same change set that publishes `0.1.0`, never speculatively.
6. **Deprecation/unpublish:** none planned. Treat published versions as
   immutable; use a new version, not unpublish, to correct a release.
7. **macOS:** add `macos-latest` to the CI matrix as a static gate only; real
   macOS KeePassXC/browser verification stays an explicit user-side gate.

### Credentials / physical actions still required from the user
- Log in to npm on this machine (`npm login`, passkey-only 2FA) — agent cannot
  do this and must never be given the password/token.
- Complete the KeePassXC human confirmation for each real write.
- Provide the GitHub repo name if the OIDC route is later exercised.

### Irreversible external writes (agent will not perform)
- `npm publish` / making the package public.
- Changing Trust from stage-only to publish-capable in the real npm registry.
- Pushing a release workflow/tag/dispatch that can publish.

## 4. What remains — physical actions only

All decisions are made (see §3 and the P5 decision record). See
`devnotes/P4-bootstrap-runbook.md` for the exact command sequence. The user
only needs to: (1) `npm login` on this machine, (2) execute the runbook's three
real commands with human passkey confirmation, (3) paste the outputs back so
the agent can record real-service evidence in `docs/phase-gates.md`. The agent
will not perform or request credentials for any of these steps.
