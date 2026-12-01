// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Pre-approve guard for a batch Stage approve.
 *
 * Approving a stage is irreversible in the sense that matters here: the staged
 * artifact becomes the published version. Before any passkey ceremony is
 * allowed to run, the facts we read from the Registry must agree with what the
 * operator approved: the same stage id, the same package, the same version, and
 * — when the operator pinned one — the same artifact digest computed from the
 * downloaded tarball itself.
 *
 * This module is deliberately pure: the caller fetches the stage facts and the
 * local artifact, and this function only decides whether they line up. Every
 * mismatch is a refusal with a redacted, field-named reason; a digest that
 * cannot be checked is a refusal too, never an implied pass.
 */
import { redact } from './redact.js';
import { fileMatchesDigest } from './tarball-digest.js';

export interface StageFacts {
  readonly stageId: string;
  readonly packageName: string;
  readonly version: string;
}

export interface ApproveExpectation {
  readonly stageId: string;
  readonly packageName: string;
  /** Optional extra pin; when present the staged version must match exactly. */
  readonly version?: string;
  /** Optional `candidateArtifactDigest`; when present it must match the bytes. */
  readonly candidateDigest?: string;
}

export type ApproveGuardOutcome =
  | { readonly ok: true; readonly digestChecked: boolean }
  | {
      readonly ok: false;
      readonly code:
        | 'STAGE_MISMATCH'
        | 'PACKAGE_MISMATCH'
        | 'VERSION_MISMATCH'
        | 'DIGEST_UNAVAILABLE'
        | 'DIGEST_MISMATCH';
      readonly detail: string;
    };

function refuse(code: Extract<ApproveGuardOutcome, { ok: false }>['code'], detail: string): ApproveGuardOutcome {
  return Object.freeze({ ok: false, code, detail: redact(detail) });
}

/**
 * Decide whether this stage may proceed to a human-confirmed approve.
 *
 * `artifactPath` is the downloaded candidate tarball. It is required as soon as
 * a `candidateDigest` is present: approving bytes we did not hash would defeat
 * the point of pinning a digest.
 */
export function verifyStageBeforeApprove(
  facts: StageFacts,
  expected: ApproveExpectation,
  artifactPath?: string
): ApproveGuardOutcome {
  if (facts.stageId !== expected.stageId) {
    return refuse('STAGE_MISMATCH', 'staged id does not match the approved stage id');
  }
  if (facts.packageName !== expected.packageName) {
    return refuse('PACKAGE_MISMATCH', 'staged package does not match the approved package');
  }
  if (expected.version !== undefined && facts.version !== expected.version) {
    return refuse('VERSION_MISMATCH', 'staged version does not match the approved version');
  }
  if (expected.candidateDigest === undefined) {
    return Object.freeze({ ok: true, digestChecked: false });
  }
  if (artifactPath === undefined) {
    return refuse('DIGEST_UNAVAILABLE', 'an approved digest was pinned but no candidate artifact was supplied');
  }
  let matches: boolean | undefined;
  try {
    matches = fileMatchesDigest(artifactPath, expected.candidateDigest);
  } catch {
    // Reading the candidate is part of the check: an artifact we cannot read
    // must refuse, never pass by default.
    return refuse('DIGEST_UNAVAILABLE', 'the candidate artifact could not be read for comparison');
  }
  if (matches === undefined) {
    return refuse('DIGEST_UNAVAILABLE', 'the approved digest or the artifact could not be read for comparison');
  }
  if (!matches) {
    return refuse('DIGEST_MISMATCH', 'candidate artifact bytes do not match the approved digest');
  }
  return Object.freeze({ ok: true, digestChecked: true });
}
