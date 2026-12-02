# P4 — First-package bootstrap runbook (stage-first)

**Status: EXECUTED — `npm-passkey-publisher@0.1.0` was published publicly on 2026-12-02.** The strategy is
fixed by `project-context/plans/remaining-release-gates.md` §3: package name
`npm-passkey-publisher` (verified available, registry 404), route **stage-first**,
first release `0.1.0` on dist-tag `latest`, `private: true` until the moment of
publication. Nothing below has been executed by the agent: npm is not logged in
on this machine (`npm whoami` → E401), and every real write needs a human
passkey. Do not mark anything `REAL_SERVICE_VERIFIED` until the user runs the
commands and pastes the real output for recording in `docs/phase-gates.md`.

## What the agent will not do

- No `npm login`, no password/token/OTP handling, no KeePassXC desktop control.
- No UIA automation (P5 decision: permanently frozen, see the decision record).
- No irreversible `npm publish` or flipping `private: false` without the user
  physically present at the keyboard for the final command.

## Prerequisites (user)

1. `npm login` on this machine with passkey-only 2FA (account verified in prior
   evidence: `ianwusb`; confirm yourself).
2. `npm config get tfa.mode` → `auth-and-writes`.
3. KeePassXC desktop app running with the disposable/test KDBX unlocked by a
   human; system Edge paired with KeePassXC-Browser.
4. A disposable package for the rehearsal, distinct from the real package:
   e.g. `npm-passkey-disposable-test`.

## Step 0 — re-verify the fail-closed default (read-only)

```bash
cd D:\npm-passkey-publisher
npm whoami
npm config get tfa.mode
npm view npm-passkey-publisher version        # expect 404 until published
```

Expected: login works, `tfa.mode=auth-and-writes`, package still 404. If
`batch run` with no env gates ever executes a write, stop.

## Step 1 — first Stage publish (human passkey)

```bash
npm run cli -- auth challenge -- stage publish <artifact.tgz> --access public
```

Record: command, exit code, any `authUrl` origin observed, the KeePassXC
confirmation timestamp, and the staged version/id printed by npm. The placeholder
`0.0.0-stage` (if used) is **not** a release.

**Two behaviours observed on 2026-12-02 that this step must account for.**

A brand-new package name cannot be stage-published first: `npm stage publish`
answers `400 Version uniqueness check failed unexpectedly` because the registry
has no versions to check uniqueness against. A first release therefore goes
straight to `npm publish`; stage-first only works from the second version on.

When the very first publish of a new name is accepted, the packument can briefly
show only `0.0.0-stage`. That is a placeholder created by the registry, not your
artifact. Always read the packument back and confirm your real version appears;
if only the placeholder is there, publish once more rather than assuming the
first attempt failed for good.

`npm stage download` is unusable on npm 11.19.1 (it aborts parsing its own JSON
on a BOM and writes nothing), so verify staged byte identity by comparing the
`shasum` from `npm stage view` against your local tarball instead.

## Step 2 — approve the staged artifact (human passkey)

```bash
npm run cli -- auth challenge -- stage approve <stage-id>
```

Record: command, exit code, passkey confirmation timestamp, then read back:

```bash
npm view npm-passkey-publisher version dist-tags dist.integrity dist.shasum --json
```

Expected for the first release: version `0.1.0`, dist-tag `latest`, integrity and
shasum matching the staged artifact. This read-back — not the command output —
is the evidence that promotes the gate.

## Step 3 — publish (only after Step 2 evidence is recorded)

Flip `private: false` in `package.json` **in the same change set** as the release,
then run the real publish with the user present:

```bash
git commit -am "release: publish npm-passkey-publisher 0.1.0"
npm run cli -- auth challenge -- publish --access public
```

Record: commit SHA, command, exit code, passkey confirmation, and a fresh
Registry read-back of version / dist-tags / integrity. Tag the commit `v0.1.0`.

## Optional — OIDC workflow later (not chosen for first release)

Only if the user later wants CI-based publishing: supply a reviewed full-SHA
action table, generate the template with `NPM_PASSKEY_WORKFLOW_INPUT` (default
stage-only), write it via `NPM_PASSKEY_WORKFLOW_WRITE`, push to GitHub, and
trigger a hosted run. Direct publish stays a structural opt-in requiring a
publish-capable Trusted Publisher.

## Evidence template (paste back to the agent)

```
account=...            tfa.mode=...          package=npm-passkey-publisher
step1: cmd=... exit=... stageId=... confirmedAt=...
step2: cmd=... exit=... confirmedAt=...
readback: version=... latest=... integrity=... shasum=...
step3: commit=... cmd=... exit=... confirmedAt=... finalReadback=...
```

The agent records these in `docs/phase-gates.md` only after real output is pasted.
