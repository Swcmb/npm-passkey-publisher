// SPDX-License-Identifier: GPL-3.0-or-later
import { EXIT_CODES } from './exit-codes.js';
import { containsSecret, redact } from './redact.js';

/**
 * FR-17 placeholder-consequence evidence gate: a NEW evidence kind reusing the
 * T-12 gate pattern. Before the FIRST Stage write the tool must either verify
 * the actual public side effect of a first Stage publish from a versioned
 * official npm source or an authorized isolated test and require explicit
 * confirmation, or stop with NEEDS_USER_ACTION while the consequence remains
 * unknown. The tool NEVER asserts the placeholder claim itself: any presented
 * consequence text comes verbatim from the evidence record, never from code,
 * help, or docs.
 */

export interface PlaceholderConsequenceEvidence {
  npmVersion: string;
  /** Versioned official npm reference, e.g. `(npm 11.19.1 docs) https://docs.npmjs.com/...`. */
  evidenceSource: string;
  /** Actual recorded authorized isolated-test evidence for this exact version. */
  testRecord: string;
  /** The VERIFIED consequence text, presented verbatim from the record only. */
  consequence: string;
  /** Whether the verified consequence includes a publicly visible placeholder publication. */
  publicPlaceholderObserved: boolean;
}

export type PlaceholderGateResult =
  | { ok: true; evidence: PlaceholderConsequenceEvidence }
  | { ok: false; exitCode: number; error: string };

const OFFICIAL_SOURCE_PATTERN = /https:\/\/docs\.npmjs\.com\/\S+/;
// `(npm 11.19.1 docs)`-style versioned official ref: the parenthesized npm version is required.
const VERSIONED_REF_PATTERN = /\(npm \d+\.\d+\.\d+[\s)]/;

export function evaluatePlaceholderEvidence(
  evidence: readonly PlaceholderConsequenceEvidence[] | undefined,
  targetNpmVersion?: string
): PlaceholderGateResult {
  const unverified = (reason: string): PlaceholderGateResult => ({
    ok: false,
    exitCode: EXIT_CODES.userActionRequired,
    error: redact(
      `PLACEHOLDER GATE UNVERIFIED: the actual public side effect of a first Stage publish is UNVERIFIED for npm ${targetNpmVersion ?? 'unspecified'}; no Stage write was performed and none will be until version-specific evidence verifies the consequence; ${reason}`
    )
  });

  const list = evidence ?? [];
  if (list.length === 0) {
    return unverified('no placeholder-consequence evidence exists for any npm version');
  }

  for (const [index, raw] of list.entries()) {
    // Fail closed on malformed entries instead of skipping them.
    const item = raw as Partial<PlaceholderConsequenceEvidence> | undefined;
    if (
      item === undefined
      || typeof item !== 'object'
      || typeof item.npmVersion !== 'string'
      || typeof item.evidenceSource !== 'string'
      || typeof item.testRecord !== 'string'
      || typeof item.consequence !== 'string'
      || typeof item.publicPlaceholderObserved !== 'boolean'
    ) {
      return unverified(`evidence[${index}] is malformed`);
    }
    for (const field of [item.npmVersion, item.evidenceSource, item.testRecord, item.consequence]) {
      if (containsSecret(field)) {
        return {
          ok: false,
          exitCode: EXIT_CODES.policyBlock,
          error: `PLACEHOLDER GATE BLOCKED: evidence[${index}] contains a secret sentinel [REDACTED]`
        };
      }
    }
    if (targetNpmVersion !== undefined && item.npmVersion !== targetNpmVersion) continue;
    if (item.npmVersion.length === 0) return unverified(`evidence[${index}].npmVersion is empty`);
    if (!OFFICIAL_SOURCE_PATTERN.test(item.evidenceSource) || !VERSIONED_REF_PATTERN.test(item.evidenceSource)) {
      return unverified(`evidence[${index}].evidenceSource is not a versioned official npm reference`);
    }
    if (item.testRecord.length === 0) return unverified(`evidence[${index}].testRecord is empty`);
    if (item.consequence.length === 0) return unverified(`evidence[${index}].consequence is empty`);
    return { ok: true, evidence: raw as PlaceholderConsequenceEvidence };
  }

  return unverified(`no evidence record matches the target npm version ${targetNpmVersion ?? 'unspecified'}`);
}
