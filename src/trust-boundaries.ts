// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * FR-19 injected Trust boundary. PURE: no child process, network, or registry
 * access happens here — real `npm trust` operations are wired OUTSIDE this
 * module by MANUAL gates. These types are the ONLY seam the T-14 trust
 * workflow core drives; automated tests inject an ACTIVE throwing fake.
 *
 * The boundary carries both the trust mutations (apply/revoke) and the
 * capability preflight queries FR-19 requires before any mutation: npm
 * version, package existence, account 2FA state, write permission, and
 * repository/workflow identity, plus the CLI/site trusted-publisher
 * capability reports used for the conflict stop.
 */

export type WritePermission = 'none' | 'read-only' | 'read-write';

export interface TrustEntry {
  packageName: string;
  repository?: string;
  workflow?: string;
  environment?: string;
  entryId?: string;
}

export interface TrustListRequest {
  packageName?: string;
}

export interface TrustVerifyRequest {
  packageName: string;
}

export interface TrustVerifyResult {
  packageName: string;
  /** False when the native response could not be parsed into the expected shape. */
  shapeValid: boolean;
  entries: readonly TrustEntry[];
}

export interface RepositoryWorkflowIdentity {
  repository: string;
  workflow: string;
}

export interface TrustCapabilityReport {
  supported: boolean;
  detail: string;
}

/**
 * The verified-environment record EVERY mutation must carry: it records what
 * was verified immediately before the write, so any observer (or strict fake)
 * can prove the preflight actually ran and agreed with reality.
 */
export interface TrustPreflightRecord {
  npmVersion: string;
  packageExists: boolean;
  twoFactorEnabled: boolean;
  writePermission: WritePermission;
  repository: string;
  workflow: string;
  existingEntryCount: number;
  cliTrustSupported: boolean;
  siteTrustSupported: boolean;
}

export interface TrustApplyRequest {
  packageName: string;
  repository: string;
  workflow: string;
  /**
   * The exact argument vector the workflow generated for the native trust
   * command (AC-14). Positional-only per the catalogued shape; NO flag of any
   * kind — `--allow-publish` is never implied or generated.
   */
  generatedArguments: readonly string[];
  verified: TrustPreflightRecord;
}

export interface TrustApplyResult {
  packageName: string;
}

export interface TrustRevokeRequest {
  packageName: string;
  generatedArguments: readonly string[];
  verified: TrustPreflightRecord;
}

export interface TrustRevokeResult {
  packageName: string;
}

/** The native command's outcome is unavailable AFTER a possible write. */
export class TrustActionUnavailableError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'TrustActionUnavailableError';
  }
}

/** The native command reported a confirmed failure with no write performed. */
export class TrustActionFailedError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'TrustActionFailedError';
  }
}

/** A boundary call violates the Trust contract (illegal flags, unverified record). */
export class IllegalTrustUseError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'IllegalTrustUseError';
  }
}

export interface TrustBoundary {
  /** Native per-package/per-scope trust listing (read-only discovery). */
  listTrustEntries(request: TrustListRequest): readonly TrustEntry[];
  /** Native trust verification; reports result-shape validity without mutation. */
  verifyTrust(request: TrustVerifyRequest): TrustVerifyResult;
  /** Capability preflight: npm version (non-empty when reportable). */
  npmVersion(): string;
  /** Capability preflight: package existence. */
  packageExists(packageName: string): boolean;
  /** Capability preflight: account 2FA state. */
  twoFactorEnabled(account: string): boolean;
  /** Capability preflight: account write permission class. */
  writePermission(account: string): WritePermission;
  /** Capability preflight: repository and workflow identity of this checkout. */
  repositoryWorkflowIdentity(): RepositoryWorkflowIdentity;
  /** CLI-side trusted-publisher capability report. */
  cliTrustCapability(): TrustCapabilityReport;
  /** Site-side trusted-publisher capability report. */
  siteTrustCapability(): TrustCapabilityReport;
  /** Native trust apply (stage-only, guarded; real runs are MANUAL gates). */
  applyTrust(request: TrustApplyRequest): TrustApplyResult;
  /**
   * Native trust revoke (destructive). FR-19: the tool MUST NOT revoke
   * existing Trust, so the automated core never drives this; real revoke is a
   * MANUAL gate wired outside the workflow core.
   */
  revokeTrust(request: TrustRevokeRequest): TrustRevokeResult;
}

export interface TrustWorkflowClock {
  now(): Date;
}
