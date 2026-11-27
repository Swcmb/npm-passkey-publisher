// SPDX-License-Identifier: GPL-3.0-or-later
import { EXIT_CODES } from './exit-codes.js';
import { containsSecret, redact } from './redact.js';

/**
 * FR-19 first-success deadline evidence gate. The claimed two-day
 * first-success window is UNVERIFIED; by default NO deadline is shown, stored,
 * or enforced. A deadline may only be displayed/persisted after versioned
 * official npm policy/source evidence — collected by a MANUAL gate — proves
 * the current policy actually states it. Nothing here fabricates evidence.
 */

export interface TrustDeadlineEvidence {
  npmVersion: string;
  /** Versioned official npm reference, e.g. `(npm 11.19.1 docs) https://docs.npmjs.com/...`. */
  evidenceSource: string;
  /** Actual recorded test/verification evidence for this exact version, never fabricated. */
  testRecord: string;
  /** True only when the CURRENT official policy was verified to state the window. */
  deadlinePolicyProven: boolean;
  /** The deadline statement EXACTLY as the verified official source states it. */
  verifiedDeadlineText: string;
}

/** Default evidence state: nothing proven; no deadline exists anywhere. */
export const UNPROVEN_TRUST_DEADLINE_EVIDENCE: readonly TrustDeadlineEvidence[] = Object.freeze([]);

export type TrustDeadlineGateResult =
  | { ok: true; evidence: TrustDeadlineEvidence }
  | { ok: false; exitCode: number; error: string };

const OFFICIAL_SOURCE_PATTERN = /https:\/\/docs\.npmjs\.com\/\S+/;
// `(npm 11.19.1 docs)`-style versioned official ref: the parenthesized npm version is required.
const VERSIONED_REF_PATTERN = /\(npm \d+\.\d+\.\d+[\s)]/;

export function evaluateTrustDeadlineEvidence(
  evidence: readonly TrustDeadlineEvidence[] | undefined,
  targetNpmVersion?: string
): TrustDeadlineGateResult {
  const blocked = (reason: string): TrustDeadlineGateResult => ({
    ok: false,
    exitCode: EXIT_CODES.policyBlock,
    error: redact(
      `DEADLINE EVIDENCE GATE BLOCKED: no first-success deadline is invented, displayed, or persisted when unverified (FR-19); ${reason}`
    )
  });

  const list = evidence ?? [];
  if (list.length === 0) {
    return blocked(
      'no TrustDeadlineEvidence exists; by default no deadline is shown or stored and real evidence collection is a MANUAL gate'
    );
  }

  for (const [index, raw] of list.entries()) {
    // ORDERING IS DELIBERATE: malformed and sentinel-bearing evidence fails
    // closed EVEN when it carries a matching npm version, instead of being
    // skipped by the version filter below.
    const item = raw as Partial<TrustDeadlineEvidence> | undefined;
    if (
      item === undefined
      || typeof item !== 'object'
      || typeof item.npmVersion !== 'string'
      || typeof item.evidenceSource !== 'string'
      || typeof item.testRecord !== 'string'
      || typeof item.verifiedDeadlineText !== 'string'
      || typeof item.deadlinePolicyProven !== 'boolean'
    ) {
      return blocked(`evidence[${index}] is malformed`);
    }
    for (const field of [item.npmVersion, item.evidenceSource, item.testRecord, item.verifiedDeadlineText]) {
      if (containsSecret(field)) {
        return blocked(`evidence[${index}] contains a secret sentinel [REDACTED]`);
      }
    }
    if (targetNpmVersion !== undefined && item.npmVersion !== targetNpmVersion) continue;
    if (item.npmVersion.length === 0) return blocked(`evidence[${index}].npmVersion is empty`);
    if (item.evidenceSource.length === 0) return blocked(`evidence[${index}].evidenceSource is empty`);
    if (!OFFICIAL_SOURCE_PATTERN.test(item.evidenceSource) || !VERSIONED_REF_PATTERN.test(item.evidenceSource)) {
      return blocked(`evidence[${index}].evidenceSource is not a versioned official npm reference`);
    }
    if (item.testRecord.length === 0) return blocked(`evidence[${index}].testRecord is empty`);
    if (item.verifiedDeadlineText.length === 0) {
      return blocked(`evidence[${index}].verifiedDeadlineText is empty; no deadline text may be invented`);
    }
    if (item.deadlinePolicyProven !== true) {
      return blocked(
        `evidence[${index}] does not prove the CURRENT official npm policy states the first-success window (deadlinePolicyProven)`
      );
    }
    return { ok: true, evidence: raw as TrustDeadlineEvidence };
  }

  return blocked(`no evidence record matches the target npm version ${targetNpmVersion ?? 'unspecified'}`);
}
