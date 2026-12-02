// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Injectable read-only probe used immediately before a Batch Stage approve.
 *
 * The public CLI intentionally supplies no concrete probe until npm has
 * produced a non-empty Stage list/view/download sample. The absent-probe
 * default refuses, so an unverified parser can never open a Passkey ceremony.
 */
import type { PreWriteCheck } from './human-gated-executor.js';
import { verifyStageBeforeApprove, type StageFacts } from './stage-approve-guard.js';

export interface StageApproveDownloadedArtifact {
  readonly stageId: string;
  readonly packageName: string;
  readonly version: string;
  /** Local .tgz created by the probe's completed npm stage download. */
  readonly artifactPath: string;
}

export interface StageApproveProbe {
  /** Read-only npm stage view equivalent. */
  inspect(stageId: string): StageFacts;
  /** Read-only npm stage download equivalent, including the actual local bytes path. */
  download(stageId: string): StageApproveDownloadedArtifact;
}

function refuse(detail: string): { readonly ok: false; readonly detail: string } {
  return Object.freeze({ ok: false, detail });
}

/**
 * Build the final pre-write check. probe is deliberately optional only so
 * callers can construct a safe, disabled CLI path before a real npm output
 * sample exists. A missing probe always refuses.
 */
export function createStageApprovePreWriteCheck(probe?: StageApproveProbe): PreWriteCheck {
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
    if (probe === undefined) {
      return refuse('STAGE PREFLIGHT: real Stage output sample and probe adapter are not configured');
    }

    const stageId = argv[2];
    try {
      const facts = probe.inspect(stageId);
      const downloaded = probe.download(stageId);
      if (downloaded.stageId !== stageId) {
        return refuse('STAGE PREFLIGHT: downloaded artifact belongs to a different Stage ID');
      }
      if (downloaded.packageName !== request.packageName) {
        return refuse('STAGE PREFLIGHT: downloaded artifact package differs from the approved package');
      }
      if (downloaded.version !== request.expectedVersion) {
        return refuse('STAGE PREFLIGHT: downloaded artifact version differs from the approved manifest version');
      }
      const verdict = verifyStageBeforeApprove(
        facts,
        {
          stageId,
          packageName: request.packageName,
          version: request.expectedVersion,
          candidateDigest: request.expectedDigest
        },
        downloaded.artifactPath
      );
      return verdict.ok
        ? Object.freeze({ ok: true })
        : refuse('STAGE PREFLIGHT: ' + verdict.code + ': ' + verdict.detail);
    } catch {
      return refuse('STAGE PREFLIGHT: Stage facts or downloaded artifact are unavailable');
    }
  };
}
