// SPDX-License-Identifier: GPL-3.0-or-later
import { EXIT_CODES } from './exit-codes.js';
import { containsSecret, redact } from './redact.js';

/**
 * FR-16 / FR-12 package preflight, frozen candidate tarball, and the
 * version-specific publish-path evidence gate.
 *
 * PURE CORE: every side effect flows through the injected boundaries below.
 * No fs, child process, git, or registry access happens in this module.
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
  /** Freeze = copy source bytes into the run-scoped artifact location. */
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

function normalizedPath(value: string): string {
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

// ---------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------

export interface PackageFileMetadata {
  name?: string;
  version?: string;
  license?: string;
  repository?: string;
  private?: boolean;
}

export interface MetadataCheckReport {
  observed: PackageFileMetadata;
  scope?: string;
  findings: readonly PreflightFinding[];
}

export type RepoGitComparisonStatus =
  | 'match'
  | 'mismatch'
  | 'missing-repository'
  | 'missing-remote'
  | 'blocked';

export interface RepoGitComparison {
  status: RepoGitComparisonStatus;
  expected?: string;
  observed?: string;
}

export type RegistryAvailabilityStatus = 'available' | 'not-published' | 'unavailable' | 'blocked';

export interface RegistryAvailabilityReport {
  status: RegistryAvailabilityStatus;
  maintainers?: readonly string[];
  permission?: 'listed' | 'unknown';
}

export interface PreflightReport {
  schemaVersion: number;
  ok: boolean;
  blocked: boolean;
  packageDir: string;
  identity: { name: string; version: string };
  metadata: MetadataCheckReport;
  repoComparison: RepoGitComparison;
  availability: RegistryAvailabilityReport;
  dryRunFileList: readonly string[];
  exclusionFindings: readonly PreflightFinding[];
  findings: readonly PreflightFinding[];
}

export interface PreflightRequest {
  packageDir: string;
  packageName: string;
  packageVersion: string;
  registryUrl: string;
  /** Registry account whose maintainer listing proves publish permission, when known. */
  expectedAccount?: string;
  boundaries: {
    pack: PackBoundary;
    fs: FsBoundary;
    registryQuery: RegistryQueryBoundary;
    git: GitBoundary;
  };
}

export type PreflightOutcome =
  | { ok: true; report: PreflightReport }
  | { ok: false; exitCode: number; error: string; report?: PreflightReport };

const REJECTED = 'PREFLIGHT REJECTED';
const BLOCKED = 'PREFLIGHT BLOCKED';

function sentinelRejection(field: string): PreflightOutcome {
  return {
    ok: false,
    exitCode: EXIT_CODES.policyBlock,
    error: `${REJECTED}: field=${field} contains a secret sentinel [REDACTED]`
  };
}

function usageRejection(field: string, reason: string): PreflightOutcome {
  return {
    ok: false,
    exitCode: EXIT_CODES.usageError,
    error: `${REJECTED}: field=${field} ${reason}`
  };
}

function finding(code: string, severity: PreflightSeverity, detail: string): PreflightFinding {
  return { code, severity, detail: redact(detail) };
}

function blocker(code: string, detail: string): PreflightFinding {
  return finding(code, 'blocker', detail);
}

function normalizeRepositoryUrl(value: string): string {
  let out = value.trim().replace(/^git\+/, '');
  const ssh = /^git@([^:/]+):(.+)$/.exec(out);
  if (ssh) out = `https://${ssh[1]}/${ssh[2]}`;
  out = out.replace(/\/+$/, '').replace(/\.git$/i, '');
  return out.toLowerCase();
}

function asRepositoryUrl(repository: unknown): string | undefined {
  if (typeof repository === 'string' && repository.trim().length > 0) return repository;
  if (typeof repository === 'object' && repository !== null && !Array.isArray(repository)) {
    const url = (repository as { url?: unknown }).url;
    if (typeof url === 'string' && url.trim().length > 0) return url;
  }
  return undefined;
}

function safeStringField(value: unknown): { kind: 'missing' } | { kind: 'sentinel' } | { kind: 'present'; value: string } {
  if (value === undefined || value === null) return { kind: 'missing' };
  if (typeof value !== 'string') return { kind: 'missing' };
  if (containsSecret(value)) return { kind: 'sentinel' };
  return { kind: 'present', value: value.trim() };
}

export function runPackagePreflight(request: PreflightRequest): PreflightOutcome {
  // 1. Input validation happens BEFORE any boundary call.
  const inputs: Array<[string, string | undefined]> = [
    ['packageDir', request.packageDir],
    ['packageName', request.packageName],
    ['packageVersion', request.packageVersion],
    ['registryUrl', request.registryUrl],
    ['expectedAccount', request.expectedAccount]
  ];
  for (const [field, value] of inputs) {
    if (value === undefined) continue;
    if (value.length === 0) return usageRejection(field, 'must be a non-empty string');
    if (containsSecret(value)) return sentinelRejection(field);
  }

  const findings: PreflightFinding[] = [];
  const packageJsonPath = `${normalizedPath(request.packageDir)}/package.json`;

  // 2. Metadata check.
  const metadataFindings: PreflightFinding[] = [];
  const observed: PackageFileMetadata = {};
  let scope: string | undefined;
  let repositoryUrl: string | undefined;

  const rawManifest = request.boundaries.fs.readFileText(packageJsonPath);
  if (rawManifest === undefined) {
    metadataFindings.push(blocker('package-manifest-unreadable', `${packageJsonPath} could not be read`));
  } else {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawManifest);
    } catch {
      parsed = undefined;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      metadataFindings.push(blocker('package-manifest-invalid-json', `${packageJsonPath} is not a valid JSON object`));
    } else {
      const manifest = parsed as Record<string, unknown>;
      const name = safeStringField(manifest.name);
      const version = safeStringField(manifest.version);
      const license = safeStringField(manifest.license);
      const repository = asRepositoryUrl(manifest.repository);
      repositoryUrl = repository === undefined || containsSecret(repository) ? undefined : repository;

      if (name.kind === 'sentinel' || version.kind === 'sentinel' || license.kind === 'sentinel'
        || (repository !== undefined && containsSecret(repository))) {
        metadataFindings.push(blocker('metadata-secret-sentinel', 'package metadata contains a secret sentinel [REDACTED]'));
      }

      observed.name = name.kind === 'sentinel' ? '[REDACTED]' : name.kind === 'present' ? redact(name.value) : undefined;
      observed.version = version.kind === 'sentinel' ? '[REDACTED]' : version.kind === 'present' ? redact(version.value) : undefined;
      observed.license = license.kind === 'sentinel' ? '[REDACTED]' : license.kind === 'present' ? redact(license.value) : undefined;
      observed.repository = repository === undefined ? undefined : redact(repository);
      observed.private = manifest.private === true ? true : undefined;

      const nameValue = name.kind === 'present' ? name.value : undefined;
      if (nameValue !== undefined && nameValue.startsWith('@')) {
        scope = nameValue.slice(1).split('/')[0] ?? undefined;
      }
      if (name.kind === 'present' && name.value !== request.packageName) {
        metadataFindings.push(blocker('metadata-name-mismatch', `package.json name ${name.value} does not match the manifest identity ${request.packageName}`));
      }
      if (version.kind === 'present' && version.value !== request.packageVersion) {
        metadataFindings.push(blocker('metadata-version-mismatch', `package.json version ${version.value} does not match the manifest identity ${request.packageVersion}`));
      }
      if (license.kind !== 'present') {
        metadataFindings.push(blocker('metadata-license-missing', 'package.json has no license field'));
      }
      if (manifest.private === true) {
        metadataFindings.push(blocker('metadata-private-true', 'package.json is marked private; it cannot be published'));
      }
      if (repository === undefined) {
        metadataFindings.push(blocker('metadata-repository-missing', 'package.json has no repository field'));
      }
    }
  }
  findings.push(...metadataFindings);

  // 3. Repository-vs-Git comparison.
  let comparison: RepoGitComparison = { status: 'missing-repository' };
  if (repositoryUrl === undefined) {
    if (metadataFindings.every((item) => item.code !== 'metadata-repository-missing' && item.code !== 'metadata-secret-sentinel')) {
      metadataFindings.push(blocker('metadata-repository-missing', 'package.json has no usable repository field'));
    }
    comparison = { status: 'missing-repository' };
  } else {
    let gitRemote: string | undefined;
    try {
      gitRemote = request.boundaries.git.remoteUrl();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      findings.push(blocker('git-boundary-failure', `Git remote query failed: ${message}`));
      gitRemote = undefined;
      comparison = { status: 'blocked', expected: redact(repositoryUrl) };
    }
    if (gitRemote !== undefined) {
      if (containsSecret(gitRemote)) {
        findings.push(blocker('repo-git-secret-sentinel', 'Git remote contains a secret sentinel [REDACTED]'));
        comparison = { status: 'blocked', expected: redact(repositoryUrl), observed: '[REDACTED]' };
      } else {
        const match = normalizeRepositoryUrl(repositoryUrl) === normalizeRepositoryUrl(gitRemote);
        comparison = {
          status: match ? 'match' : 'mismatch',
          expected: redact(repositoryUrl),
          observed: redact(gitRemote)
        };
        if (!match) {
          findings.push(blocker('repo-git-mismatch', `package repository ${repositoryUrl} differs from the Git remote ${gitRemote}`));
        }
      }
    } else if (comparison.status !== 'blocked') {
      findings.push(blocker('repo-git-remote-missing', 'no Git remote URL could be read for comparison'));
      comparison = { status: 'missing-remote', expected: redact(repositoryUrl) };
    }
  }

  // 4. Registry availability and permission.
  // Fail-closed default: if the query never resolves, the report stays unavailable.
  const availability: RegistryAvailabilityReport = { status: 'unavailable' };
  try {
    const query = request.boundaries.registryQuery.query(request.packageName, request.registryUrl);
    if (query.status === 'available') {
      const maintainers = (query.maintainers ?? []).map((maintainer) => redact(maintainer));
      if ((query.maintainers ?? []).some((maintainer) => containsSecret(maintainer))) {
        availability.status = 'blocked';
        availability.maintainers = ['[REDACTED]'];
        findings.push(blocker('registry-secret-sentinel', 'registry availability response contains a secret sentinel [REDACTED]'));
      } else {
        availability.status = 'available';
        availability.maintainers = maintainers;
        availability.permission = maintainers.length > 0 ? 'listed' : 'unknown';
        if (request.expectedAccount !== undefined) {
          if (!(query.maintainers ?? []).includes(request.expectedAccount)) {
            findings.push(blocker('permission-missing', `account ${request.expectedAccount} is not listed among registry maintainers`));
          }
        }
      }
    } else {
      availability.status = 'not-published';
      findings.push(finding('registry-not-published', 'info', `package ${request.packageName} is not published on the target registry yet`));
      availability.permission = 'unknown';
      if (request.expectedAccount !== undefined) {
        findings.push(finding('permission-unknown', 'warning', 'permission cannot be checked before first publication'));
      }
    }
  } catch {
    availability.status = 'unavailable';
    findings.push(blocker('registry-unavailable', 'registry availability query failed; failing closed before any publish decision'));
  }

  // 5. Native pack dry-run + exclusion scan of the proposed list.
  // Scan the RAW normalized paths: redaction must happen for display only,
  // never before the exclusion/secret scan of untrusted names.
  let dryRunFileList: readonly string[] = [];
  let exclusionFindings: readonly PreflightFinding[] = [];
  try {
    const dryRun = request.boundaries.pack.dryRun(normalizedPath(request.packageDir));
    const rawList = dryRun.fileList.map((entry) => normalizedPath(entry));
    exclusionFindings = scanForExclusions(rawList);
    dryRunFileList = rawList.map((entry) => redact(entry));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    findings.push(blocker('pack-dry-run-failed', `npm pack dry-run failed: ${message}`));
    exclusionFindings = [];
  }
  findings.push(...exclusionFindings);

  // 6. Read-only report assembly.
  const ok = !findings.some((item) => item.severity === 'blocker');
  const report: PreflightReport = {
    schemaVersion: PREFLIGHT_SCHEMA_VERSION,
    ok,
    blocked: !ok,
    packageDir: redact(normalizedPath(request.packageDir)),
    identity: { name: redact(request.packageName), version: redact(request.packageVersion) },
    metadata: { observed, ...(scope === undefined ? {} : { scope }), findings: metadataFindings },
    repoComparison: comparison,
    availability,
    dryRunFileList,
    exclusionFindings,
    findings
  };
  if (!ok) {
    const codes = findings.filter((item) => item.severity === 'blocker').map((item) => item.code);
    return {
      ok: false,
      exitCode: EXIT_CODES.policyBlock,
      error: `${BLOCKED}: ${codes.join(', ')}`,
      report
    };
  }
  return { ok: true, report };
}

// ---------------------------------------------------------------------------
// Frozen candidate tarball (FR-12)
// ---------------------------------------------------------------------------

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

function isPathInside(child: string, parent: string): boolean {
  const c = normalizedPath(child).replace(/\/+$/, '');
  const p = normalizedPath(parent).replace(/\/+$/, '');
  if (c === p) return true;
  if (p.length === 0) return false;
  return c.startsWith(`${p}/`);
}

function hasUnsafeSegment(path: string): boolean {
  // Absolute paths legitimately start with (or contain) empty segments after
  // normalization; only a ".." traversal segment is unsafe.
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

    if (hasUnsafeSegment(request.artifactDir)) {
      return rejected(EXIT_CODES.usageError, 'CANDIDATE REJECTED: field=artifactDir must not contain empty or ".." path segments');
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

// ---------------------------------------------------------------------------
// Version-specific publish-path evidence gate (FR-16)
// ---------------------------------------------------------------------------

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
