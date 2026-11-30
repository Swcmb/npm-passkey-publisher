# P1 — Real-service runbook: one disposable-package write via the human-gated batch path

**Status: PROPOSED RUNBOOK — NOT VERIFICATION EVIDENCE.** Nothing in this file has been
executed against a live Registry by the assistant. Every step below requires a real npm
account, real credentials, a disposable package, and a **human** pressing the passkey in
the KeePassXC desktop window. Do not record any of this as `REAL_SERVICE_VERIFIED` until
*you* run it and paste the real command output into `docs/phase-gates.md`.

This runbook complements the hermetic chain test
(`test/integration/write-path-full-chain.integration.test.ts`), which proves only that the
gates, argv binding and scheduler state machine are correct with stubs. It proves nothing
about live npm behavior.

## What is deliberately NOT automated

- No UIA / auto-click / passkey scripting. UIA stays frozen; the assistant must never
  produce a `weakensHumanConfirmation` capability.
- No argv is invented from a manifest or catalog shape. The only argv source is the
  explicit approval document you write and review by hand.
- No token/assertion is captured. npm keeps owning `doneUrl` polling; the tool only
  observes the auth URL, dispatches it to the system browser, and reports npm's real exit
  code.
- No blind retry. An unresolved write becomes `UNKNOWN_OUTCOME` and must be reconciled by
  a read-only Registry read-back before anything can be re-driven.

## Prerequisites (same real environment as `PHASE-C-REAL-VERIFICATION.md`)

| Item | Why | Known-good value from prior verification |
| --- | --- | --- |
| npm account, `npm whoami` works | real write authorization | `ianwusb` |
| `npm config get tfa.mode` = `auth-and-writes` | writes must emit a WebAuthn challenge | confirmed on 2026-11-30 |
| Disposable package you own | real publish target | e.g. `npm-passkey-disposable-test` |
| Isolated KDBX + keyfile + passkey entry | human passkey confirmation | `.workbuddy/passkey-test/*` (git-ignored) |
| System Edge + KeePassXC-Browser paired | WebAuthn ceremony | confirmed on 2026-11-30 |
| KeePassXC desktop app running | **a human must click the passkey prompt** | do not minimize/automate |

## Step 0 — confirm the real boundary is still closed

Before opening any gate, prove default behavior on the disposable package:

```bash
npm whoami
npm config get tfa.mode
npm view <disposable-package> dist-tags --json
```

`batch run` with **no** env gates must produce `writes=0` / `manualGate=PENDING` and zero
challenge calls. If a write executes here, stop — the fail-closed default is broken.

## Step 1 — prepare a manifest with exactly one write operation

Create a batch manifest containing one destructive write (e.g. catalog `npm-publish` for
the disposable package at a fresh version) and, optionally, one read-only operation. Record
the manifest hash printed by `batch plan`; you will bind the approvals to it.

```bash
npm run cli -- batch plan <manifest-file>
```

## Step 2 — write the two approval documents by hand

There are **two** independent gates. Both must be satisfied; either one alone blocks the
write.

1. **Capability approval** (`NPM_PASSKEY_BATCH_APPROVAL`) — binds the executable operation
   to the manifest hash, the candidate artifact digest and an expiry. Form: the
   `ApprovalCapability` object validated by `src/capability.ts`:

   ```json
   {
     "manifestHash": "<hash from batch plan>",
     "operations": ["<operation-id>"],
     "candidateArtifactDigest": "<sha512 SRI of the tarball you built>",
     "expiresAt": "2026-12-01T00:00:00.000Z"
   }
   ```

2. **Argv approval** (`NPM_PASSKEY_WRITE_APPROVAL`) — binds the *exact npm argv* to the
   operation identity. This is the document added in P1; the tool returns argv verbatim
   from it and never derives argv from a manifest/catalog shape. Form
   (`version` must be the number `1`):

   ```json
   {
     "version": 1,
     "writes": {
       "<operation-id>": {
         "catalogId": "npm-publish",
         "package": "<disposable-package>",
         "argv": ["publish", "--provenance"]
       }
     }
   }
   ```

Rules enforced by `src/write-argv-approval.ts` (all fail-closed):
- `operationId`, `catalogId`, `package` must match the scheduler request exactly;
- no secret sentinel anywhere, no secret-bearing flag (`--token`, `--password`,
  `--api-key`, `--otp`, …), no newline / CR / NUL in any arg;
- missing or malformed document -> no argv provider -> every write `blockedByPolicy`.

**Do not put credentials in the argv document.** npm reads credentials from its own
logged-in config; the document only names the command.

## Step 3 — run the write with both gates open

```bash
NPM_PASSKEY_BATCH_APPROVAL='<capability json>' \
NPM_PASSKEY_WRITE_APPROVAL='<argv json>' \
NPM_PASSKEY_BATCH_WRITE=1 \
NPM_PASSKEY_REAL_CHALLENGE=1 \
npm run cli -- batch run <manifest-file>
```

Expected real behavior:
- the router sends the write to the human-gated executor (reads keep the catalog executor);
- the executor calls the real `runRealChallenge` boundary: npm emits its web `authUrl`,
  the tool opens it in system Edge, and **you** confirm the passkey in KeePassXC;
- the operation reaches `SUCCEEDED` only after npm exits 0 and the postcondition check
  passes. If npm exits non-zero after a possible write, the operation becomes
  `UNKNOWN_OUTCOME` and the run is `interrupted` — **do not re-run immediately**.

Record the `runId`, the operation states (`status <runId>`) and npm's real exit code.

## Step 4 — reconcile any unresolved outcome with read-only Registry read-back

```bash
NPM_PASSKEY_BATCH_RECONCILE=1 npm run cli -- resume <runId>
```

This only reads (`npm view <pkg> dist-tags --json` and
`npm view <pkg>@<version> dist.integrity --json`). It resolves an `UNKNOWN_OUTCOME` to:
- `not-applied` -> safe to re-drive after your confirmation;
- `applied-verified` -> `SUCCEEDED` with **no re-execution**;
- `applied-digest-mismatch` -> `POSTCONDITION_MISMATCH`, run quarantined, no republish;
- `registry-unavailable` -> still unresolved, requires confirmation, no blind retry.

Note: npm metadata exposes only `sha512-…` SRI integrity. An approved digest in
`sha256:<hex>` form cannot be compared to it and is reported unavailable; use an SRI
digest for the approval until a tarball-download digest reader exists.

Independently confirm the write landed:

```bash
npm view <disposable-package> dist-tags --json
npm view <disposable-package>@<version> dist.integrity --json
```

## Step 5 — record evidence (only if you actually ran it)

Paste the **real** captured output (runId, status table, resume report, `npm view` output)
into `docs/phase-gates.md` and mark the row `REAL_SERVICE_VERIFIED` with the date and the
CI/run context. Until then the honest status remains: hermetic full-chain proven, live
one-package write **pending user execution**.

## Failure handling

| Symptom | Meaning | Action |
| --- | --- | --- |
| `BLOCKED_BY_POLICY` | a gate or the approval binding did not match | check both env docs and the operation identity; do not disable a gate |
| `UNKNOWN_OUTCOME` / `interrupted` | write may have started | run Step 4 reconciliation; never blindly retry |
| `POSTCONDITION_MISMATCH` / `quarantined` | registry digest differs from approved value | stop; no automatic rollback or republish exists by design |
| `registry-unavailable` | read-back failed | retry read-back later; still no blind retry |
