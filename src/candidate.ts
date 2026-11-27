// SPDX-License-Identifier: GPL-3.0-or-later
import { EXIT_CODES } from './exit-codes.js';
import { containsSecret, redact } from './redact.js';
import {
  type FsBoundary,
  type PackBoundary,
  type PackCreationResult,
  type PreflightClock,
  type PreflightFinding,
  type TarballInspectBoundary,
  normalizedPath,
  scanForExclusions
} from './preflight-boundaries.js';

/**
 * FR-12 frozen candidate tarball: run-scoped creation, file-bytes digest,
 * single-freeze ledger, and re-hash verification before any package-related
 * remote write. PURE core; every side effect goes through injected boundaries.
 */

export interface FrozenCandidate {
  runId: string;
  packageName: string;
  packageVersion: string;
  artifactPath: string;
  /** SHA-256 of the frozen file bytes: `sha256:<hex>`. */
  digest: string;
  contents: readonly string[];
  contentExclusions: readonly PreflightFinding[];
  clean: boolean;
  frozenAt: string;
}

export interface CandidateFreezeRequest {
  runId: string;
  packageDir: string;
  packageName: string;
  packageVersion: string;
  /** Run-scoped artifact location OUTSIDE the package directory. */
  artifactDir: string;
  boundaries: {
    pack: PackBoundary;
    fs: FsBoundary;
    inspect: TarballInspectBoundary;
  };
  clock: PreflightClock;
}

export type CandidateResult =
  | { ok: true; candidate: FrozenCandidate }
  | { ok: false; exitCode: number; error: string };

export type CandidateVerification =
  | { ok: true; digest: string }
  | { ok: false; exitCode: number; error: string };

export interface CandidateLedger {
  freeze(request: CandidateFreezeRequest): CandidateResult;
  candidateFor(runId: string): FrozenCandidate | undefined;
  frozenRuns(): readonly string[];
}

function artifactNameFor(packageName: string, packageVersion: string): string {
  const scoped = packageName.replace(/^@/, '').replace('/', '-');
  return `${scoped}-${packageVersion}.tgz`;
}

function looksLikeWindowsPath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || value.includes('\\');
}

/**
 * Containment comparisons are case-insensitive only for Windows-style paths
 * (NTFS/Win32 are case-insensitive); POSIX-style paths keep case sensitivity.
 */
function containmentKey(value: string): string {
  const normalized = normalizedPath(value).replace(/\/+$/, '');
  return looksLikeWindowsPath(normalized) ? normalized.toLowerCase() : normalized;
}

function isPathInside(child: string, parent: string): boolean {
  const c = containmentKey(child);
  const p = containmentKey(parent);
  if (p.length === 0) return false;
  return c === p || c.startsWith(`${p}/`);
}

/**
 * Absolute paths legitimately start with (or contain) empty segments after
 * normalization; only a ".." traversal segment is unsafe. Applied to BOTH the
 * package dir and the artifact dir.
 */
function hasUnsafeSegment(path: string): boolean {
  return normalizedPath(path).split('/').some((segment) => segment === '..');
}

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

export function createCandidateLedger(): CandidateLedger {
  const frozen = new Map<string, FrozenCandidate>();

  const freeze = (request: CandidateFreezeRequest): CandidateResult => {
    const rejected = (exitCode: number, error: string): CandidateResult => ({
      ok: false,
      exitCode,
      error: redact(error)
    });

    for (const [field, value] of [
      ['runId', request.runId],
      ['packageDir', request.packageDir],
      ['packageName', request.packageName],
      ['packageVersion', request.packageVersion],
      ['artifactDir', request.artifactDir]
    ] as const) {
      if (typeof value !== 'string' || value.length === 0) {
        return rejected(EXIT_CODES.usageError, `CANDIDATE REJECTED: field=${field} must be a non-empty string`);
      }
      if (containsSecret(value)) {
        return rejected(EXIT_CODES.policyBlock, `CANDIDATE REJECTED: field=${field} contains a secret sentinel [REDACTED]`);
      }
    }

    if (hasUnsafeSegment(request.packageDir)) {
      return rejected(EXIT_CODES.usageError, 'CANDIDATE REJECTED: field=packageDir must not contain ".." path segments');
    }
    if (hasUnsafeSegment(request.artifactDir)) {
      return rejected(EXIT_CODES.usageError, 'CANDIDATE REJECTED: field=artifactDir must not contain ".." path segments');
    }
    if (isPathInside(request.artifactDir, request.packageDir)) {
      return rejected(
        EXIT_CODES.usageError,
        'CANDIDATE REJECTED: field=artifactDir must be a run-scoped artifact location outside the package directory'
      );
    }

    if (frozen.has(request.runId)) {
      return rejected(
        EXIT_CODES.policyBlock,
        `CANDIDATE FROZEN: run ${request.runId} already has a frozen candidate; regeneration or substitution under the same approval is prohibited`
      );
    }

    const artifactName = artifactNameFor(request.packageName, request.packageVersion);
    const expectedArtifactPath = `${normalizedPath(request.artifactDir)}/${artifactName}`;

    let packResult: PackCreationResult;
    try {
      packResult = request.boundaries.pack.pack(
        normalizedPath(request.packageDir),
        normalizedPath(request.artifactDir),
        artifactName
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return rejected(EXIT_CODES.operationalFailure, `CANDIDATE PACK FAILED: ${message}`);
    }

    if (normalizedPath(packResult.artifactPath) !== expectedArtifactPath) {
      return rejected(
        EXIT_CODES.policyBlock,
        `CANDIDATE SUBSTITUTION: pack reported artifact ${packResult.artifactPath} instead of the requested run-scoped path ${expectedArtifactPath}`
      );
    }

    let hex: string | undefined;
    try {
      hex = request.boundaries.fs.sha256Hex(expectedArtifactPath);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return rejected(EXIT_CODES.operationalFailure, `CANDIDATE UNREADABLE: frozen artifact could not be hashed: ${message}`);
    }
    if (hex === undefined || !SHA256_HEX_PATTERN.test(hex)) {
      return rejected(EXIT_CODES.operationalFailure, `CANDIDATE UNREADABLE: frozen artifact ${expectedArtifactPath} could not be hashed from its file bytes`);
    }
    const digest = `sha256:${hex}`;

    let contents: readonly string[];
    let contentExclusions: readonly PreflightFinding[];
    try {
      const rawContents = request.boundaries.inspect
        .listTarballEntries(expectedArtifactPath)
        .map((entry) => normalizedPath(entry));
      // Scan raw entries first (sentinel + pattern detection), then redact for display.
      contentExclusions = scanForExclusions(rawContents);
      contents = rawContents.map((entry) => redact(entry));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return rejected(EXIT_CODES.operationalFailure, `CANDIDATE INSPECT FAILED: frozen artifact contents could not be listed: ${message}`);
    }

    const candidate: FrozenCandidate = {
      runId: request.runId,
      packageName: redact(request.packageName),
      packageVersion: redact(request.packageVersion),
      artifactPath: expectedArtifactPath,
      digest,
      contents,
      contentExclusions,
      clean: contentExclusions.length === 0,
      frozenAt: request.clock.now().toISOString()
    };
    frozen.set(request.runId, candidate);
    return { ok: true, candidate };
  };

  return {
    freeze,
    candidateFor: (runId: string) => frozen.get(runId),
    frozenRuns: () => [...frozen.keys()]
  };
}

/**
 * FR-12: re-hash the frozen file from its bytes. A missing artifact or a
 * digest mismatch means the frozen candidate was tampered with or substituted:
 * the approval is invalid and NO package-related remote write may proceed.
 */
export function verifyFrozenCandidate(candidate: FrozenCandidate, fs: FsBoundary): CandidateVerification {
  let hex: string | undefined;
  try {
    hex = fs.sha256Hex(candidate.artifactPath);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      exitCode: EXIT_CODES.policyBlock,
      error: `FROZEN CANDIDATE UNVERIFIABLE: re-hash failed: ${message}`
    };
  }
  if (hex === undefined || !SHA256_HEX_PATTERN.test(hex)) {
    return {
      ok: false,
      exitCode: EXIT_CODES.policyBlock,
      error: `FROZEN CANDIDATE MISSING: artifact ${candidate.artifactPath} is gone; the approval cannot be honored`
    };
  }
  const digest = `sha256:${hex}`;
  if (digest !== candidate.digest) {
    return {
      ok: false,
      exitCode: EXIT_CODES.policyBlock,
      error: `FROZEN CANDIDATE TAMPERED: re-hashed ${digest} differs from the frozen digest ${candidate.digest}; approval invalid`
    };
  }
  return { ok: true, digest };
}

export function verifyCandidateAgainstApproval(
  candidate: FrozenCandidate,
  approvalDigest: string,
  fs: FsBoundary
): CandidateVerification {
  if (containsSecret(approvalDigest)) {
    return {
      ok: false,
      exitCode: EXIT_CODES.policyBlock,
      error: 'APPROVAL BLOCKED: field=approvalDigest contains a secret sentinel [REDACTED]'
    };
  }
  const rehash = verifyFrozenCandidate(candidate, fs);
  if (!rehash.ok) return rehash;
  if (candidate.digest !== approvalDigest) {
    return {
      ok: false,
      exitCode: EXIT_CODES.policyBlock,
      error: `APPROVAL BLOCKED: approval binds digest ${approvalDigest} but the frozen candidate is ${candidate.digest}; regeneration or substitution is prohibited`
    };
  }
  return rehash;
}

export function assertCandidateClean(candidate: FrozenCandidate): CandidateVerification {
  if (candidate.clean) return { ok: true, digest: candidate.digest };
  const codes = candidate.contentExclusions.map((item) => item.code).join(', ');
  return {
    ok: false,
    exitCode: EXIT_CODES.policyBlock,
    error: `CANDIDATE UNSAFE: frozen tarball contains excluded content (${codes}); publish blocked before any remote write`
  };
}
