// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * FR-17/FR-18 injected Stage and Registry boundaries. PURE: no child process,
 * network, or registry access happens here — real native `npm stage publish`,
 * `npm publish`, and registry reads are wired OUTSIDE this module by manual
 * gates. These types are the ONLY seam the Stage-first workflow core drives.
 */

export interface StagePublishRequest {
  runId: string;
  packageName: string;
  packageVersion: string;
  /** The frozen candidate .tgz passed through unchanged as the package-spec. */
  artifactPath: string;
  registryUrl: string;
  account: string;
}

export interface StagePublishResult {
  stageId: string;
}

export interface DirectPublishRequest {
  runId: string;
  packageName: string;
  packageVersion: string;
  /** The frozen candidate .tgz passed through unchanged as the package-spec. */
  artifactPath: string;
  registryUrl: string;
  account: string;
}

export interface DirectPublishResult {
  packageName: string;
  packageVersion: string;
}

export interface StageListRequest {
  packageName?: string;
  account?: string;
}

export interface StageRecord {
  stageId: string;
  packageName: string;
  packageVersion: string;
  status?: string;
}

/**
 * FR-18 approval confirmation record. ALL six fields are mandatory: package,
 * version, Stage ID, tarball hash, target account, manifest hash.
 */
export interface StageApprovalRecord {
  packageName: string;
  packageVersion: string;
  stageId: string;
  tarballHash: string;
  targetAccount: string;
  manifestHash: string;
}

export interface StageActionResult {
  stageId: string;
}

/**
 * Read-only metadata npm reports for `npm stage download <id> --json`. The
 * tarball bytes themselves are written by npm into its own working directory;
 * this descriptor is only the parsed JSON envelope (name/version/filename/
 * size/integrity/shasum/entryCount), never the tarball bytes.
 */
export interface StageDownloadDescriptor {
  stageId?: string;
  packageName: string;
  packageVersion: string;
  filename: string;
  size?: number;
  integrity?: string;
  shasum?: string;
  entryCount?: number;
}

/**
 * The native command's outcome is unavailable AFTER a possible write (timeout,
 * killed process, unreadable response): the result is unresolved and must be
 * reconciled before any retry. NEVER mapped to success or to a plain failure.
 */
export class StageActionUnavailableError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'StageActionUnavailableError';
  }
}

/** The native command reported a confirmed failure with no write performed. */
export class StageActionFailedError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'StageActionFailedError';
  }
}

/** A boundary call violates the Stage contract (unknown Stage ID, non-.tgz spec). */
export class IllegalStageUseError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'IllegalStageUseError';
  }
}

export interface StageBoundary {
  /** Native Stage publish with the frozen .tgz package-spec. */
  publish(request: StagePublishRequest): StagePublishResult;
  /** Native direct publish with the same frozen .tgz package-spec (direct-first path). */
  publishDirect(request: DirectPublishRequest): DirectPublishResult;
  /** Native per-account/per-package Stage listing. */
  list(request: StageListRequest): readonly StageRecord[];
  /** Native per-Stage-ID inspect. */
  inspect(stageId: string): StageRecord;
  /**
   * Native per-Stage-ID tarball download (read-only). Returns the parsed JSON
   * metadata npm prints with `--json`; the tarball bytes land in npm's own
   * working directory and are not read here.
   */
  download(stageId: string): StageDownloadDescriptor;
  /**
   * Read back the STAGED artifact digest (sha256:<hex>). Throws
   * StageActionUnavailableError when the read-back is unavailable.
   */
  readArtifactDigest(stageId: string): string;
  /** Native per-Stage-ID approval with the full confirmation record. */
  approve(stageId: string, record: StageApprovalRecord): StageActionResult;
  /** Native per-Stage-ID rejection (destructive). */
  reject(stageId: string): StageActionResult;
}

export interface RegistryVersionMetadata {
  version: string;
  distTags: Readonly<Record<string, string>>;
}

export class RegistryReadUnavailableError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'RegistryReadUnavailableError';
  }
}

/** FR-22 postcondition reads: version metadata and tarball digest read-back. */
export interface RegistryBoundary {
  versionMetadata(packageName: string): RegistryVersionMetadata;
  /** SHA-256 hex digest of the published tarball bytes. */
  tarballSha256(packageName: string, version: string): string;
}

export interface StageWorkflowClock {
  now(): Date;
}
