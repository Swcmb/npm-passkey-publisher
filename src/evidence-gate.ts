// SPDX-License-Identifier: GPL-3.0-or-later
import { EXIT_CODES } from './exit-codes.js';
import { containsSecret, redact } from './redact.js';

/**
 * FR-16 version-specific publish-path evidence gate. Stage/direct stay
 * unsupported and blocked BEFORE any remote write until version-specific
 * evidence proves both required capabilities. Default state: unproven/blocked.
 * Real evidence collection is T-13/real gates — nothing here fabricates evidence.
 */

export type PublishPath = 'stage' | 'direct';

export interface PublishPathEvidence {
  npmVersion: string;
  registryKind: string;
  noRepackProven: boolean;
  registryReadBackProven: boolean;
  /** Versioned official npm reference, e.g. `(npm 11.19.1 docs) https://docs.npmjs.com/...`. */
  evidenceSource: string;
  /** Actual recorded test evidence for this exact version, never fabricated. */
  testRecord: string;
}

/** Default evidence state: everything unproven, every publish path blocked. */
export const UNPROVEN_PUBLISH_PATH_EVIDENCE: readonly PublishPathEvidence[] = Object.freeze([]);

export type PublishPathGateResult =
  | { ok: true; evidence: PublishPathEvidence }
  | { ok: false; exitCode: number; error: string };

const OFFICIAL_SOURCE_PATTERN = /https:\/\/docs\.npmjs\.com\/\S+/;
// `(npm 11.19.1 docs)`-style versioned official ref: the parenthesized npm version is required.
const VERSIONED_REF_PATTERN = /\(npm \d+\.\d+\.\d+[\s)]/;

export function evaluatePublishPathEvidence(
  evidence: readonly PublishPathEvidence[] | undefined,
  path: PublishPath,
  targetNpmVersion?: string
): PublishPathGateResult {
  const blocked = (reason: string): PublishPathGateResult => ({
    ok: false,
    exitCode: EXIT_CODES.policyBlock,
    error: redact(
      `EVIDENCE GATE BLOCKED: ${path} publish path stays unsupported before any remote write; ${reason}`
    )
  });

  const list = evidence ?? [];
  if (list.length === 0) {
    return blocked(
      'no version-specific PublishPathEvidence exists; stage/direct are unproven by default and real evidence collection is T-13/real gates'
    );
  }

  for (const [index, raw] of list.entries()) {
    // ORDERING IS DELIBERATE: malformed and sentinel-bearing evidence fails
    // closed EVEN when it carries an older npm version, instead of being
    // skipped by the version filter below. The conservative direction is
    // required by FR-16 ("unproven paths fail closed"); T-13 must NOT turn
    // this into a skip-and-continue.
    const item = raw as Partial<PublishPathEvidence> | undefined;
    if (
      item === undefined
      || typeof item !== 'object'
      || typeof item.npmVersion !== 'string'
      || typeof item.registryKind !== 'string'
      || typeof item.evidenceSource !== 'string'
      || typeof item.testRecord !== 'string'
      || typeof item.noRepackProven !== 'boolean'
      || typeof item.registryReadBackProven !== 'boolean'
    ) {
      return blocked(`evidence[${index}] is malformed`);
    }
    for (const field of [item.npmVersion, item.registryKind, item.evidenceSource, item.testRecord]) {
      if (containsSecret(field)) {
        return blocked(`evidence[${index}] contains a secret sentinel [REDACTED]`);
      }
    }
    if (targetNpmVersion !== undefined && item.npmVersion !== targetNpmVersion) continue;
    if (item.npmVersion.length === 0) return blocked(`evidence[${index}].npmVersion is empty`);
    if (item.registryKind.length === 0) return blocked(`evidence[${index}].registryKind is empty`);
    if (!OFFICIAL_SOURCE_PATTERN.test(item.evidenceSource) || !VERSIONED_REF_PATTERN.test(item.evidenceSource)) {
      return blocked(`evidence[${index}].evidenceSource is not a versioned official npm reference`);
    }
    if (item.testRecord.length === 0) return blocked(`evidence[${index}].testRecord is empty`);
    if (item.noRepackProven !== true) {
      return blocked(`evidence[${index}] does not prove the target npm version consumes the exact frozen .tgz without repacking (no-repack)`);
    }
    if (path === 'direct' && item.registryReadBackProven !== true) {
      return blocked(`evidence[${index}] does not prove target-Registry read-back of the published tarball for post-write digest comparison (read-back)`);
    }
    return { ok: true, evidence: raw as PublishPathEvidence };
  }

  return blocked(`no evidence record matches the target npm version ${targetNpmVersion ?? 'unspecified'}`);
}
