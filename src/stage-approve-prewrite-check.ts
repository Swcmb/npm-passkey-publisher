// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Final pre-write check for a Batch Stage approve.
 *
 * Runs immediately before the passkey ceremony and refuses unless the staged
 * artifact is provably the one an operator approved. The proof does not use
 * `npm stage download`: on npm 11.19.1 that command aborts on a BOM parse error
 * and writes nothing, so there is no downloaded path to compare. Instead two
 * links are verified against the operator's own local tarball:
 *
 *   1. local tarball SHA-256  ==  the approved `candidateDigest`
 *      (the bytes I am about to approve are the bytes I approved), and
 *   2. local tarball SHA-1    ==  the staged `shasum` from `npm stage view`
 *      (the bytes I approved are the bytes the Registry staged).
 *
 * Together those make the approved digest and the staged artifact the same
 * bytes. Any missing link, unreadable artifact or mismatch refuses, and the
 * public CLI supplies no probe at all until an operator wires one, so an
 * unverified parser can never open a passkey ceremony.
 */
import type { PreWriteCheck } from './human-gated-executor.js';
import { verifyStageBeforeApprove } from './stage-approve-guard.js';
import { digestOfFile, fileMatchesDigest, toPrefixedDigest } from './tarball-digest.js';

export interface StageApproveProbe {
  /** Read-only `npm stage view` equivalent for one stage id. */
  inspect(stageId: string): {
    readonly stageId: string;
    readonly packageName: string;
    readonly version: string;
    /** Registry-reported SHA-1 of the staged bytes. */
    readonly shasum: string;
  };
}

export interface StageApprovePreWriteDeps {
  /** Absent means every approve refuses (the safe public-CLI default). */
  readonly probe?: StageApproveProbe;
  /**
   * The operator's local tarball for a stage id. Without it the byte-identity
   * links cannot be checked, so the check refuses.
   */
  readonly artifactPath?: (stageId: string) => string | undefined;
}

function refuse(detail: string): { readonly ok: false; readonly detail: string } {
  return Object.freeze({ ok: false, detail });
}

export function createStageApprovePreWriteCheck(deps: StageApprovePreWriteDeps = {}): PreWriteCheck {
  return (request, argv) => {
    if (request.catalogId !== 'npm-stage-approve') {
      return refuse('STAGE PREFLIGHT: only npm-stage-approve is permitted by this probe');
    }
    if (argv.length !== 3 || argv[0] !== 'stage' || argv[1] !== 'approve' || !argv[2]) {
      return refuse('STAGE PREFLIGHT: exact argv must be stage approve <stage-id>');
    }
    if (request.packageName === undefined || request.expectedVersion === undefined) {
      return refuse('STAGE PREFLIGHT: approved package and manifest version are required');
    }
    if (request.expectedDigest === undefined) {
      return refuse('STAGE PREFLIGHT: approved candidate digest is unavailable');
    }
    if (deps.probe === undefined) {
      return refuse('STAGE PREFLIGHT: real Stage output sample and probe adapter are not configured');
    }

    const stageId = argv[2];
    const artifactPath = deps.artifactPath?.(stageId);
    if (artifactPath === undefined) {
      return refuse('STAGE PREFLIGHT: no local candidate artifact is available for byte comparison');
    }

    let facts: ReturnType<StageApproveProbe['inspect']>;
    try {
      facts = deps.probe.inspect(stageId);
    } catch {
      return refuse('STAGE PREFLIGHT: Stage facts are unavailable');
    }

    const verdict = verifyStageBeforeApprove(
      facts,
      {
        stageId,
        packageName: request.packageName,
        version: request.expectedVersion,
        candidateDigest: request.expectedDigest
      },
      artifactPath
    );
    if (!verdict.ok) {
      return refuse(`STAGE PREFLIGHT: ${verdict.code}: ${verdict.detail}`);
    }

    // Link 2: the local bytes must be the bytes the Registry staged.
    let localSha1: string;
    try {
      localSha1 = toPrefixedDigest(digestOfFile(artifactPath, 'sha1'));
    } catch {
      return refuse('STAGE PREFLIGHT: the local candidate artifact could not be read');
    }
    const stagedSha1 = `sha1:${facts.shasum.toLowerCase()}`;
    if (fileMatchesDigest(artifactPath, stagedSha1) !== true) {
      return refuse('STAGE PREFLIGHT: local artifact does not match the staged shasum');
    }
    if (localSha1 !== stagedSha1) {
      return refuse('STAGE PREFLIGHT: staged shasum comparison was inconsistent');
    }

    return Object.freeze({ ok: true });
  };
}
