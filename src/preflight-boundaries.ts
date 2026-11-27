// SPDX-License-Identifier: GPL-3.0-or-later
import { containsSecret, redact } from './redact.js';

/**
 * T-12 injected preflight boundaries and the exclusion scan (FR-16).
 * PURE: no fs, child process, git, or registry access happens here.
 */

export const PREFLIGHT_SCHEMA_VERSION = 1;

export type PreflightSeverity = 'blocker' | 'warning' | 'info';

export interface PreflightFinding {
  code: string;
  severity: PreflightSeverity;
  detail: string;
}

// ---------------------------------------------------------------------------
// Injected boundaries
// ---------------------------------------------------------------------------

export interface FsBoundary {
  readFileText(path: string): string | undefined;
  readFileBytes(path: string): Uint8Array | undefined;
  /** SHA-256 hex digest computed from the FILE BYTES at path, or undefined. */
  sha256Hex(path: string): string | undefined;
  /**
   * T-13 recovery hook: copy source bytes back into the run-scoped artifact
   * location when the frozen artifact was lost or damaged and a verified
   * mirror exists. Copying bytes after the fact is NOT freezing — artifact
   * identity is the digest recorded at freeze time; any restored copy MUST be
   * re-verified via `verifyFrozenCandidate` before any package-related remote
   * write, exactly like the original artifact.
   */
  freezeFileBytes(sourcePath: string, targetPath: string): boolean;
}

export interface PackDryRunResult {
  fileList: readonly string[];
  tarballName?: string;
}

export interface PackCreationResult {
  artifactPath: string;
}

export interface PackBoundary {
  /** Read-only dry-run: proposes the file list without creating an artifact. */
  dryRun(packageDir: string): PackDryRunResult;
  /** Real native packing into the run-scoped artifact location. */
  pack(packageDir: string, artifactDir: string, artifactName: string): PackCreationResult;
}

export interface RegistryQueryResult {
  status: 'available' | 'not-published';
  maintainers?: readonly string[];
}

export class RegistryQueryUnavailableError extends Error {
  public constructor() {
    super('registry availability query unavailable');
    this.name = 'RegistryQueryUnavailableError';
  }
}

export interface RegistryQueryBoundary {
  query(name: string, registryUrl: string): RegistryQueryResult;
}

export interface GitBoundary {
  remoteUrl(remoteName?: string): string | undefined;
}

export interface TarballInspectBoundary {
  listTarballEntries(path: string): readonly string[];
}

export interface PreflightClock {
  now(): Date;
}

// ---------------------------------------------------------------------------
// Exclusion scan (dry-run list AND frozen tarball contents)
// ---------------------------------------------------------------------------

export interface ExclusionPattern {
  name: string;
  pattern: RegExp;
}

/**
 * FR-16: secret/database/cache exclusions. Every hit is a publish-blocking
 * finding, in the dry-run list and again in the frozen tarball contents.
 */
export const EXCLUSION_SCAN_PATTERNS: readonly ExclusionPattern[] = Object.freeze([
  { name: 'env-file', pattern: /(^|\/)\.env($|\.)/i },
  { name: 'trailing-env-file', pattern: /\.env$/i },
  { name: 'private-key-file', pattern: /\.(pem|key|p12|pfx|kdbx|keyx)$/i },
  { name: 'credentials-file', pattern: /(^|\/)(credentials?|secrets?)(\.|\/|$)/i },
  { name: 'token-file', pattern: /(^|\/)tokens?(\.|\/|$)|\.token$/i },
  { name: 'ssh-key-file', pattern: /(^|\/)id_(rsa|ed25519|ecdsa|dsa)$/i },
  { name: 'database-file', pattern: /\.(sqlite|sqlite3|db)$/i },
  { name: 'npmrc-file', pattern: /(^|\/)\.npmrc$/i },
  { name: 'node-modules-dir', pattern: /(^|\/)node_modules(\/|$)/i },
  { name: 'vcs-dir', pattern: /(^|\/)\.git(\/|$)/i },
  { name: 'cache-dir', pattern: /(^|\/)\.cache(\/|$)/i },
  { name: 'os-cache-file', pattern: /(^|\/)\.DS_Store$/i },
  { name: 'debug-log-file', pattern: /(^|\/)npm-debug\.log/i }
]);

export function normalizedPath(value: string): string {
  return value.replace(/\\/g, '/');
}

export function scanForExclusions(paths: readonly string[]): readonly PreflightFinding[] {
  const findings: PreflightFinding[] = [];
  for (const raw of paths) {
    const path = normalizedPath(raw);
    if (containsSecret(path)) {
      findings.push({ code: 'excluded-file:secret-sentinel', severity: 'blocker', detail: '[REDACTED]' });
      continue;
    }
    for (const exclusion of EXCLUSION_SCAN_PATTERNS) {
      if (exclusion.pattern.test(path)) {
        findings.push({
          code: `excluded-file:${exclusion.name}`,
          severity: 'blocker',
          detail: redact(path)
        });
        break;
      }
    }
  }
  return findings;
}
