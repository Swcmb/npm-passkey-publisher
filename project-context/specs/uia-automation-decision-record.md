# UIA Passkey-Automation Decision Record (P5)

> Status: **DECIDED — KEEP UIA DISABLED / FROZEN** (2026-12-01). The user
> delegated this decision to the agent. The threat model in §3 has unmitigated
> rows (window spoofing, clickjacking, wrong-challenge confirmation, secret
> leakage) and no concrete driver exists to answer them with evidence. Enabling
> automation would weaken the project's human-confirmation red line, so the
> default-off policy in §5 is adopted as the final decision. No runtime
> behavior is changed by this document: `enabled` stays false, no driver is
> shipped, and UIA stays out of every public CLI path.

## 1. Question

Should this tool enable experimental Windows UI Automation (UIA) to click
through the KeePassXC passkey confirmation window, so a batch write can proceed
without a human at the keyboard?

## 2. Current fact base (verified against the repository)

- `src/windows-ui-automation-adapter.ts` is a **fail-closed seam only**. It has
  no concrete `UiaDriver` in the repository; `enabled !== true`, a missing
  driver, or an RP-ID mismatch all return `unavailable`.
- Every result carries `experimental: true`, `weakensHumanConfirmation: true`,
  `notOfficialKeePassApi: true`. Even a successful `confirmed` result is never
  promoted to real-service evidence.
- The public CLI never enables UIA: the human-gated write executor explicitly
  "never automates UIA", and the write-path security tests forbid UIA symbols
  in `human-gated-executor.ts`, `write-argv-approval.ts`, and
  `write-path-router.ts`.
- `docs/phase-gates.md` Phase 3 marks unattended passkey automation as
  **BLOCKED** (project red line) pending a threat model, an authorization model,
  and a default-off `weakensHumanConfirmation` spec.
- `docs/architecture.md` Non-goals forbid automating the passkey confirmation
  window without exactly that explicit, default-off, marked spec.

## 3. Threat model (required before any decision)

Automating the confirmation window adds attack surface that the existing
passkey contract tests do not cover. At minimum the following must be modeled:

| Risk | Description | Mitigation status |
| --- | --- | --- |
| Window spoofing | UIA targets the wrong window or a look-alike confirmation dialog | No driver exists; unmitigated if one is added |
| Clickjacking / overlay | Another window overlays the confirmation surface | Unmitigated |
| Wrong RP ID / wrong challenge | Automation confirms a prompt for a different RP or stale authUrl | Adapter checks RP ID only; challenge binding is not automated |
| Stale / replay authUrl | A previously observed authUrl is reused | Not addressed by the adapter |
| DB lock / unlock prompt | KDBX is locked, or an unlock prompt is mistaken for confirmation | Documented limitation; no detection |
| OS authentication prompt | A Windows auth prompt is mistaken for the KeePassXC window | Documented limitation; no detection |
| Multi-user / RDP / locked desktop | Session ambiguity makes the target window unreliable | Documented limitation |
| Wrong-click side effect | An automated click authorizes an unintended write | Unmitigated |
| Secret leakage | KDBX, token, or secret appears in logs/errors | `redact` applies to adapter errors; driver behavior unverified |
| Driver exception → silent success | A thrown driver error is misreported as confirmed | Adapter maps driver exceptions to `unavailable` |

A concrete driver would have to answer every row above with evidence, not
assumption.

## 4. Authorization model (required before any decision)

The current write argv-approval document binds exact argv to
operation/catalog/package and rejects secrets/newlines/mismatches — but it
still requires a **human** passkey confirmation. It is not a UIA authorization.
A decision to enable UIA would need answers to:

1. **Who** authorizes a single automated confirmation, and with what scope
   (one operation, one disposable package, one session, or a global switch)?
2. Is a human still required to be present?
3. Is a pre-authorization document required, with a time limit and an
   allowlist of RP ID / command / package?
4. What audit trail records each automated confirmation?
5. What kill switch and human takeover path exist on failure?

## 5. Default-off policy (must hold regardless of the decision)

- `enabled` stays `false`; no default driver is shipped.
- UIA is never wired into a public CLI or default path.
- Contract-only results are never relabeled real-service.
- All results keep the three risk markers.
- Any enablement is a separate opt-in, a separate phase gate, an independent
  review, and real-service evidence before status changes.

## 6. Recommendation

Keep UIA **disabled** and frozen at spec stage. The structural seam is complete
and correctly fail-closed; the missing inputs are a threat-model sign-off, an
authorization model, and a user decision. The agent-side work required to reach
a decision is this record plus a review checklist and a negative-test matrix —
all of which can be produced without changing runtime behavior.

**Decision (2026-12-01):** keep UIA disabled and frozen at spec stage. The user
delegated this decision to the agent. The unmitigated threat-model rows and the
human-confirmation red line make enablement unjustified. This closes P5 at the
strategy level. Revisiting would require a concrete driver plus evidence for
every §3 row and a new explicit authorization — not merely a config flip.
