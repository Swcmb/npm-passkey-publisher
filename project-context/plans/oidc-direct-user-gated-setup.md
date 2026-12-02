# OIDC Direct Publish — user-gated setup (2026-12-02)

## What is ready (agent-side, no real external write)

- The OIDC generator supports an explicit `publishMode: 'direct'` opt-in.
  Its output is `generated-template-only`, passes all 9 static policy checks
  including `publishStep`, carries `permissions: contents: read, id-token: write`
  and runs `npm publish --provenance` with no `NPM_TOKEN`.
- A direct template for `npm-passkey-publisher` was generated and reviewed with
  `workflow_dispatch` as the trigger. It has NOT been written to the repo or
  executed.
- Reviewed action SHAs used for the template (from `git ls-remote` on the
  version tags, to be confirmed by the operator before use):
  - `actions/checkout@v4` → `11d5960a326750d5838078e36cf38b85af677262`
  - `actions/setup-node@v4` → `49933ea5288caeca8642d1e84afbd3f7d6820020`

## What remains user-gated

1. **Publish-capable Trusted Publisher.** The existing Trusted Publisher for
   `npm-passkey-publisher-test` only has `createStagedPackage`. Direct publish
   needs a Trust configuration with `--allow-publish`. Adding it changes the
   real npm account's release authority; the agent will not perform it.
2. **Hosted run.** A GitHub-hosted workflow run must execute the OIDC publish
   with provenance.
3. **Registry proof.** Independent read-back of version, dist-tag, integrity
   and provenance.

## Proposed sequence (for the user to run or explicitly authorize)

1. Write the reviewed direct workflow to `.github/workflows/direct-publish.yml`
   and push it to `Swcmb/npm-passkey-publisher`. The generator's write path is
   opt-in via `NPM_PASSKEY_WORKFLOW_WRITE` and only writes inside
   `.github/workflows/`.
2. Create/extend the Trusted Publisher with publish permission:

   ```powershell
   npm trust github <package> --repository Swcmb/npm-passkey-publisher --file direct-publish.yml --allow-publish
   ```

   This itself requires an npm 2FA challenge; complete it in the browser when
   prompted.
3. Trigger the hosted `workflow_dispatch` run and record its URL.
4. Read back from the Registry; only then promote the OIDC direct gate from
   PENDING to real in `docs/phase-gates.md`.

## Red lines that stay in force

- No persistent npm write token is created.
- Stage-only remains the default template mode; direct is explicit opt-in.
- Static checks and a generated template never satisfy the real-service gate.
- UIA automation stays frozen; FR-19 revoke stays manual-only.
