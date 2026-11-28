// SPDX-License-Identifier: GPL-3.0-or-later
import { createCandidateLedger } from './candidate.js';
import { EXIT_CODES } from './exit-codes.js';
import {
  evaluatePublishPathEvidence,
  UNPROVEN_PUBLISH_PATH_EVIDENCE,
  type PublishPath
} from './evidence-gate.js';
import {
  PREFLIGHT_SCHEMA_VERSION,
  runPackagePreflight,
  type PreflightOutcome,
  type PreflightReport
} from './preflight.js';
import {
  type FsBoundary,
  type GitBoundary,
  type PackBoundary,
  type RegistryQueryBoundary,
  normalizedPath
} from './preflight-boundaries.js';
import { containsSecret, redact } from './redact.js';

/**
 * C-3 read-only package scan. PURE core: every local/native/registry read
 * flows through injected boundaries, no registry protocol is reimplemented,
 * and the only possible write is the caller-supplied local inventory path.
 */

export const SCAN_SCHEMA_VERSION = 1;

export interface ScanBoundaries {
  fs: FsBoundary;
  pack: PackBoundary;
  git: GitBoundary;
  registryQuery: RegistryQueryBoundary;
  /** Explicit caller-supplied local output sink; absent means stdout-only. */
  writeOutput?: (path: string, text: string) => void;
}

export interface ScanRequest {
  packageDir: string;
  outputPath?: string;
  registryUrl: string;
  boundaries: ScanBoundaries;
}

export interface ScanGate {
  status: 'PROVEN' | 'BLOCKED';
  detail: string;
}

export interface ScanInventory {
  schemaVersion: number;
  command: 'scan <dir>';
  packageDir: string;
  identity: { name: string; version: string; scope?: string };
  metadata: PreflightReport['metadata'];
  repoComparison: PreflightReport['repoComparison'];
  availability: PreflightReport['availability'];
  dryRunFileList: readonly string[];
  exclusionFindings: PreflightReport['exclusionFindings'];
  findings: PreflightReport['findings'];
  publishPrerequisites: {
    ok: boolean;
    blocked: boolean;
    blockingCodes: readonly string[];
    gates: Record<PublishPath, ScanGate>;
  };
  packaging: { mode: 'dry-run-only'; frozenRuns: readonly string[] };
  registryQueryMode: 'offline-read-only';
  preflightSchemaVersion: number;
  remoteWrites: 0;
}

export type ScanResult =
  | { ok: true; exitCode: number; inventory: ScanInventory; outputPath?: string; stdout: string }
  | { ok: false; exitCode: number; error: string; inventory?: ScanInventory };

function hasUnsafeSegment(path: string): boolean {
  return normalizedPath(path).split('/').some((segment) => segment === '..');
}

function rejected(exitCode: number, error: string): ScanResult {
  return { ok: false, exitCode, error: redact(error) };
}

function publishGate(path: PublishPath): ScanGate {
  const gate = evaluatePublishPathEvidence(UNPROVEN_PUBLISH_PATH_EVIDENCE, path);
  return gate.ok
    ? { status: 'PROVEN', detail: redact(`versioned evidence: ${gate.evidence.npmVersion}`) }
    : { status: 'BLOCKED', detail: redact(gate.error) };
}

export function runScan(request: ScanRequest): ScanResult {
  const { packageDir, outputPath, registryUrl, boundaries } = request;

  // 1. Validate every caller-controlled path/URL BEFORE any boundary call.
  for (const [field, value] of [
    ['packageDir', packageDir],
    ['registryUrl', registryUrl]
  ] as const) {
    if (typeof value !== 'string' || value.length === 0) {
      return rejected(EXIT_CODES.usageError, `SCAN USAGE ERROR: field=${field} must be a non-empty string`);
    }
    if (containsSecret(value)) {
      return rejected(EXIT_CODES.policyBlock, `SCAN REJECTED: field=${field} contains a secret sentinel [REDACTED]`);
    }
  }
  if (hasUnsafeSegment(packageDir)) {
    return rejected(EXIT_CODES.usageError, 'SCAN USAGE ERROR: field=packageDir must not contain ".." segments');
  }
  if (outputPath !== undefined) {
    if (typeof outputPath !== 'string' || outputPath.length === 0) {
      return rejected(EXIT_CODES.usageError, 'SCAN USAGE ERROR: field=outputPath must be a non-empty string');
    }
    if (containsSecret(outputPath)) {
      return rejected(EXIT_CODES.policyBlock, 'SCAN REJECTED: field=outputPath contains a secret sentinel [REDACTED]');
    }
    if (hasUnsafeSegment(outputPath)) {
      return rejected(EXIT_CODES.usageError, 'SCAN USAGE ERROR: field=outputPath must not contain ".." segments');
    }
  }

  // 2. Read the manifest locally to obtain the identity required by preflight.
  const manifestPath = `${normalizedPath(packageDir)}/package.json`;
  let rawManifest: string | undefined;
  try {
    rawManifest = boundaries.fs.readFileText(manifestPath);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return rejected(EXIT_CODES.operationalFailure, `SCAN OPERATIONAL FAILURE: package.json read failed: ${detail}`);
  }
  if (rawManifest === undefined) {
    return rejected(EXIT_CODES.usageError, `SCAN USAGE ERROR: ${manifestPath} not found; no scan was performed`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawManifest);
  } catch {
    return rejected(EXIT_CODES.usageError, 'SCAN USAGE ERROR: package.json is not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return rejected(EXIT_CODES.usageError, 'SCAN USAGE ERROR: package.json must be a JSON object');
  }
  const manifest = parsed as Record<string, unknown>;
  const name = manifest.name;
  const version = manifest.version;
  if (typeof name !== 'string' || name.trim().length === 0 || typeof version !== 'string' || version.trim().length === 0) {
    return rejected(EXIT_CODES.usageError, 'SCAN USAGE ERROR: package.json requires non-empty name and version');
  }
  if (containsSecret(name) || containsSecret(version)) {
    return rejected(EXIT_CODES.policyBlock, 'SCAN REJECTED: package identity contains a secret sentinel [REDACTED]');
  }

  // 3. Reuse the existing preflight core; no npm command or registry protocol is reimplemented.
  let outcome: PreflightOutcome;
  try {
    outcome = runPackagePreflight({
      packageDir,
      packageName: name,
      packageVersion: version,
      registryUrl,
      boundaries: {
        pack: boundaries.pack,
        fs: boundaries.fs,
        registryQuery: boundaries.registryQuery,
        git: boundaries.git
      }
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return rejected(EXIT_CODES.operationalFailure, `SCAN OPERATIONAL FAILURE: preflight failed: ${detail}`);
  }
  const report = outcome.report;
  if (report === undefined) {
    return rejected(
      outcome.ok ? EXIT_CODES.operationalFailure : outcome.exitCode,
      outcome.ok ? 'SCAN OPERATIONAL FAILURE: preflight returned no report' : outcome.error
    );
  }

  // 4. Assemble the sanitized inventory. The candidate ledger is always fresh:
  // scan only ever inspects a dry-run file list and never freezes a tarball.
  const frozenRuns = createCandidateLedger().frozenRuns();
  const inventory: ScanInventory = {
    schemaVersion: SCAN_SCHEMA_VERSION,
    command: 'scan <dir>',
    packageDir: redact(normalizedPath(packageDir)),
    identity: {
      name: redact(name),
      version: redact(version),
      ...(report.metadata.scope === undefined ? {} : { scope: redact(report.metadata.scope) })
    },
    metadata: report.metadata,
    repoComparison: report.repoComparison,
    availability: report.availability,
    dryRunFileList: report.dryRunFileList,
    exclusionFindings: report.exclusionFindings,
    findings: report.findings,
    publishPrerequisites: {
      ok: report.ok,
      blocked: report.blocked,
      blockingCodes: report.findings.filter((item) => item.severity === 'blocker').map((item) => item.code),
      gates: { stage: publishGate('stage'), direct: publishGate('direct') }
    },
    packaging: { mode: 'dry-run-only', frozenRuns },
    registryQueryMode: 'offline-read-only',
    preflightSchemaVersion: PREFLIGHT_SCHEMA_VERSION,
    remoteWrites: 0
  };

  // Final defense in depth: no secret sentinel may survive into the serialized report.
  const text = `${redact(JSON.stringify(inventory, null, 2))}\n`;
  if (outputPath !== undefined) {
    const write = boundaries.writeOutput;
    if (write === undefined) {
      return rejected(EXIT_CODES.operationalFailure, 'SCAN OPERATIONAL FAILURE: no local output writer was provided');
    }
    try {
      write(outputPath, text);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return rejected(EXIT_CODES.operationalFailure, `SCAN OUTPUT WRITE FAILED: ${detail}`);
    }
  }

  const exitCode = report.blocked ? EXIT_CODES.policyBlock : EXIT_CODES.success;
  const common = {
    exitCode,
    inventory,
    ...(outputPath === undefined ? {} : { outputPath })
  };
  if (exitCode === EXIT_CODES.success) {
    const stdout = [
      `SCAN INVENTORY: packageDir=${redact(normalizedPath(packageDir))}`,
      ...(outputPath === undefined ? [] : [`output=${redact(outputPath)}`]),
      `blocked=false`,
      `findings=${report.findings.length}`
    ].join('; ');
    return { ok: true, ...common, stdout: `${stdout}\n` };
  }
  const codes = inventory.publishPrerequisites.blockingCodes.join(', ');
  return { ok: false, ...common, error: `SCAN BLOCKED: preflight reported blockers (${codes})` };
}
