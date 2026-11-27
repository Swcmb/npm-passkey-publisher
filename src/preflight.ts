// SPDX-License-Identifier: GPL-3.0-or-later
import { EXIT_CODES } from './exit-codes.js';
import { containsSecret, redact } from './redact.js';
import {
  type FsBoundary,
  type GitBoundary,
  type PackBoundary,
  type PreflightFinding,
  type RegistryQueryBoundary,
  normalizedPath,
  scanForExclusions,
  PREFLIGHT_SCHEMA_VERSION
} from './preflight-boundaries.js';

// Compatibility export surface: the T-12 public API stays importable from
// './preflight.js' while the implementation is split by concern.
export * from './preflight-boundaries.js';
export * from './candidate.js';
export * from './evidence-gate.js';

/**
 * FR-16 package preflight: metadata/permission/registry checks, repository-vs-Git
 * comparison, dry-run pack file list, and the exclusion scan. Produces a
 * read-only report; any blocker finding blocks publish (exit 3, T-11 state
 * semantics). PURE core — every side effect flows through injected boundaries.
 */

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

function finding(code: string, severity: PreflightFinding['severity'], detail: string): PreflightFinding {
  return { code, severity, detail: redact(detail) };
}

function blocker(code: string, detail: string): PreflightFinding {
  return finding(code, 'blocker', detail);
}

/**
 * Repository comparison normalization: `git+` prefix, `.git` suffix, ssh form
 * and trailing separators are stripped; ONLY scheme and host are lowercased —
 * the path is preserved because repository hosts may serve case-sensitive paths.
 */
function normalizeRepositoryUrl(value: string): string {
  let out = value.trim().replace(/^git\+/, '');
  const ssh = /^git@([^:/]+):(.+)$/.exec(out);
  if (ssh && ssh[1] !== undefined && ssh[2] !== undefined) out = `https://${ssh[1]}/${ssh[2]}`;
  out = out.replace(/[\\/]+$/, '').replace(/\.git$/i, '');
  const url = /^(https?:\/\/)([^/]+)(\/.*)?$/i.exec(out);
  if (!url || url[1] === undefined || url[2] === undefined) return out;
  return `${url[1].toLowerCase()}${url[2].toLowerCase()}${url[3] ?? ''}`;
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
