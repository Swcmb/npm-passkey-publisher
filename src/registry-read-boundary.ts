// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Read-only Registry read-back boundary for Batch reconciliation.
 *
 * This implements {@link RegistryReadBoundary} so the scheduler can resolve an
 * `UNKNOWN_OUTCOME` operation by asking the live Registry what actually landed,
 * WITHOUT ever opening a write path. Only catalog `registry-reads` shapes are
 * interpreted; every other catalog id (including all writes) is refused as
 * unsupported (fail-closed -> `registry-unavailable`).
 *
 * Two concrete implementations share one contract:
 *
 * - {@link createReadOnlyRegistryBoundary}: the real (opt-in) reader. It runs
 *   bounded read-only `npm view` queries through an injected
 *   {@link NpmProcessRunner} (a real PTY runner when opted in) and never mutates
 *   npm config. Any non-zero exit, unparseable output, or absent digest is
 *   thrown so the caller maps it to a `registry-unavailable` verdict — this
 *   module never fabricates `applied`.
 * - {@link createRecordedRegistryBoundary}: a deterministic caller-supplied
 *   stand-in for tests and contract coverage. It reads no network and returns
 *   only what the caller seeded.
 *
 * Digest semantics (deliberately conservative):
 *
 * The Registry's `dist.integrity` is a SHA-512 SRI string (with `dist.shasum`
 * as SHA-1); npm metadata never exposes a SHA-256 tarball digest. A SHA-256
 * approved digest therefore cannot be proven from `npm view` alone — that needs
 * a tarball-download digest reader, which is out of scope here. So:
 *
 * - no `expectedDigest` -> a published version is `applied:true`,
 *   `digestMatch:true`, with the observed integrity as `observedDigest`;
 * - `expectedDigest` in SRI form (`sha512-...`/`sha256-...`) -> compared
 *   verbatim and reported as `digestMatch` true/false;
 * - `expectedDigest` in any other form (e.g. `sha256:<hex>` compared against a
 *   `sha512-` integrity) -> thrown as unavailable rather than guessed, so a
 *   healthy run is never falsely quarantined and success is never fabricated.
 *
 * Reconciliation semantics (per {@link RegistryReconcileQuery}): a package the
 * Registry has no record of resolves to `applied:false` (not-applied), which
 * lets the scheduler safely re-execute because the write demonstrably did not
 * land.
 */
import type { NpmProcessResult, NpmProcessRunner } from './npm-exec.js';
import { containsSecret, redact } from './redact.js';
import { digestOfFile, parseDigest, toPrefixedDigest } from './tarball-digest.js';
import type {
  RegistryReadBoundary,
  RegistryReconcileQuery,
  RegistryReconcileVerdict
} from './scheduler.js';

/** npm package names, optionally scoped. Kept aligned with npm-exec's `sameShape`. */
const PACKAGE_NAME_PATTERN = /^(?:@[A-Za-z0-9._-]+\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** A concrete published version token (no ranges/tags/wildcards). */
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
/** An SRI content-integrity string as npm exposes it (sha512- or sha256- base64). */
const SRI_INTEGRITY_PATTERN = /^sha(?:512|256)-[A-Za-z0-9+/]+={0,2}$/;

/** Signals the read-back could not be completed; callers map this to `registry-unavailable`. */
export class RegistryReadbackUnavailableError extends Error {
  public constructor(message: string) {
    super(`REGISTRY READ-BACK UNAVAILABLE: ${redact(message)}`);
    this.name = 'RegistryReadbackUnavailableError';
  }
}

/** Internal signal: the Registry has no record of the package. */
class PackageNotFoundError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'PackageNotFoundError';
  }
}

export interface ReadOnlyRegistryBoundaryOptions {
  /** The only side-effect surface; a recording stub or a real PTY runner. */
  readonly runner: NpmProcessRunner;
  /** Evidence label for the runner; never implies Registry authentication or a write. */
  readonly executionMode: 'recorded' | 'real-local';
  /** Child environment. Secret names/values and non-allowlisted names are blocked by the runner. */
  readonly env?: Readonly<Record<string, string>>;
  /** Catalog id -> reconcilable? Defaults to the shipped read-only registry-reads ids. */
  readonly isReconcilable?: (catalogId: string) => boolean;
  /**
   * Optional local artifact lookup. When an approved digest uses the
   * `sha256:<hex>` / `sha512:<hex>` form, the Registry's SRI string cannot be
   * compared to it directly; supplying the exact tarball lets the boundary
   * compute the same algorithm over the real bytes instead of giving up.
   * Returning `undefined` keeps the previous fail-closed behaviour.
   */
  readonly artifactPath?: (query: RegistryReconcileQuery) => string | undefined;
}

interface LookupResult {
  readonly applied: boolean;
  readonly version?: string;
  readonly integrity?: string;
}

function assertPackageName(packageName: string): void {
  if (typeof packageName !== 'string' || !PACKAGE_NAME_PATTERN.test(packageName) || containsSecret(packageName)) {
    throw new RegistryReadbackUnavailableError('invalid or secret-bearing package name');
  }
}

/**
 * Parse `npm view <pkg> dist-tags --json` output. Scalar or singleton-array
 * values are accepted; a missing/empty `latest` is `undefined` (not published),
 * while invalid JSON is unavailable.
 */
function parseDistTagsLatest(text: string | undefined): string | undefined {
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new RegistryReadbackUnavailableError('dist-tags read-back produced no output');
  }
  let value: unknown;
  try {
    value = JSON.parse(text.trim());
  } catch {
    throw new RegistryReadbackUnavailableError('dist-tags read-back was not valid JSON');
  }
  const asString = (candidate: unknown): string | undefined => {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate;
    if (Array.isArray(candidate) && candidate.length === 1 && typeof candidate[0] === 'string') return candidate[0];
    return undefined;
  };
  let candidate: string | undefined;
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    candidate = asString((value as Record<string, unknown>)['latest']);
  } else {
    candidate = asString(value);
  }
  if (candidate === undefined) return undefined;
  if (!VERSION_PATTERN.test(candidate)) {
    throw new RegistryReadbackUnavailableError('dist-tags "latest" was not a concrete version');
  }
  return candidate;
}

/**
 * Parse `npm view <pkg>@<version> dist.integrity --json` output (scalar or
 * singleton). Returns the SRI integrity string VERBATIM; the caller compares it
 * to an approved SRI digest. Non-SRI output is unavailable.
 */
function parseIntegritySRI(text: string | undefined): string {
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new RegistryReadbackUnavailableError('integrity read-back produced no output');
  }
  const trimmed = text.trim();
  let decoded: unknown;
  try {
    decoded = JSON.parse(trimmed);
  } catch {
    decoded = trimmed.replace(/^"|"$/g, '');
  }
  const integrity = Array.isArray(decoded) && decoded.length === 1 && typeof decoded[0] === 'string'
    ? decoded[0]
    : decoded;
  if (typeof integrity !== 'string' || !SRI_INTEGRITY_PATTERN.test(integrity)) {
    throw new RegistryReadbackUnavailableError('registry integrity was not a sha512/sha256 SRI string');
  }
  return integrity;
}

/**
 * Decide `digestMatch` for an observed integrity against an approved digest.
 * Only comparable SRI forms are compared; a cross-algorithm approval is thrown
 * as unavailable instead of guessed (see module docstring).
 */
function digestMatches(
  expectedDigest: string,
  observedIntegrity: string,
  artifactDigest?: string
): boolean {
  if (SRI_INTEGRITY_PATTERN.test(expectedDigest)) {
    return expectedDigest === observedIntegrity;
  }
  // A hex-form approval can only be answered by digesting the real bytes.
  const approved = parseDigest(expectedDigest);
  const actual = parseDigest(artifactDigest);
  if (
    approved !== undefined &&
    actual !== undefined &&
    approved.algorithm === actual.algorithm
  ) {
    return approved.hex === actual.hex;
  }
  throw new RegistryReadbackUnavailableError(
    'approved digest form is not comparable to registry SRI integrity; a tarball-download digest reader is required for exact identity'
  );
}

export function createReadOnlyRegistryBoundary(
  options: ReadOnlyRegistryBoundaryOptions
): RegistryReadBoundary {
  const env = options.env ?? {};
  const isReconcilable = options.isReconcilable ?? defaultIsReconcilable;

  /**
   * Digest the exact local artifact with the algorithm the approval used, so a
   * `sha256:<hex>` approval can be answered from real bytes. An unreadable
   * artifact becomes `registry-unavailable`, never a silent match.
   */
  const artifactDigestFor = (query: RegistryReconcileQuery): string | undefined => {
    const artifactPath = options.artifactPath?.(query);
    if (artifactPath === undefined) return undefined;
    const algorithm = parseDigest(query.expectedDigest)?.algorithm ?? 'sha256';
    try {
      return toPrefixedDigest(digestOfFile(artifactPath, algorithm));
    } catch (error) {
      throw new RegistryReadbackUnavailableError(
        `artifact digest could not be read (${error instanceof Error ? error.message : String(error)})`
      );
    }
  };

  const readText = (args: readonly string[]): string | undefined => {
    if (args.some((arg) => containsSecret(arg) || arg.includes('\n'))) {
      throw new RegistryReadbackUnavailableError('secret-bearing or malformed read-back argv');
    }
    let result: NpmProcessResult;
    try {
      result = options.runner(args, env, {
        globalConfigAccess: 'none',
        configMutation: 'forbidden',
        manualOnly: false,
        brokerAutomation: { challengeInspection: false, providerSelection: false, authAutomation: false },
        launcher: options.executionMode === 'real-local'
          ? {
              kind: 'real-pty',
              verified: true,
              note: 'Opt-in real Registry read-back via the PTY runner. Read-only; not an auth or write operation.'
            }
          : {
              kind: 'pty-stub',
              verified: false,
              note: 'Recording stub only; no real npm process was launched.'
            },
        providerScope: {
          provider: 'none',
          challengeId: undefined,
          scopeToken: 'registry-read-boundary-scope',
          disposed: false
        }
      });
    } catch (error) {
      throw new RegistryReadbackUnavailableError(
        `read-back runner failed: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    if (result.exitCode !== undefined && result.exitCode !== 0) {
      const detail = `${result.stderr ?? ''} ${result.stdout ?? ''}`.toLowerCase();
      // A not-found (404 / E404) is a legitimate "not published" signal, surfaced
      // separately by the caller; any other non-zero exit is unavailable.
      if (/\be404\b|\b404\b|not found/.test(detail)) {
        throw new PackageNotFoundError('registry returned not-found for the queried package');
      }
      throw new RegistryReadbackUnavailableError(`read-back child exit ${result.exitCode}`);
    }
    return result.stdout;
  };

  const lookup = (query: RegistryReconcileQuery): LookupResult => {
    assertPackageName(query.packageName);
    let text: string | undefined;
    try {
      text = readText(['view', query.packageName, 'dist-tags', '--json']);
    } catch (error) {
      if (error instanceof PackageNotFoundError) return { applied: false };
      throw error;
    }
    const version = parseDistTagsLatest(text);
    if (version === undefined) return { applied: false };
    const integrity = parseIntegritySRI(
      readText(['view', `${query.packageName}@${version}`, 'dist.integrity', '--json'])
    );
    return { applied: true, version, integrity };
  };

  return Object.freeze({
    reconcile(query: RegistryReconcileQuery): RegistryReconcileVerdict {
      if (!isReconcilable(query.catalogId)) {
        throw new RegistryReadbackUnavailableError(
          `catalog id ${query.catalogId} is not a read-only registry-reads shape`
        );
      }
      const observed = lookup(query);
      if (!observed.applied) {
        return { applied: false };
      }
      const observedDigest = observed.integrity;
      if (observedDigest === undefined) {
        throw new RegistryReadbackUnavailableError('applied verdict carried no observed integrity digest');
      }
      if (query.expectedDigest === undefined) {
        return { applied: true, digestMatch: true, observedDigest };
      }
      return {
        applied: true,
        digestMatch: digestMatches(query.expectedDigest, observedDigest, artifactDigestFor(query)),
        observedDigest
      };
    }
  });
}

function defaultIsReconcilable(catalogId: string): boolean {
  return catalogId === 'npm-view-version' || catalogId === 'npm-view-dist-tags';
}

export interface RecordedRegistryVerdictSeed {
  /** Per-operation verdicts; a missing entry resolves to `{ applied:false }`. */
  readonly verdicts?: Readonly<Record<string, RegistryReconcileVerdict>>;
  /** Operation ids whose read-back should throw (unavailable). */
  readonly unavailable?: readonly string[];
}

export interface RecordedRegistryBoundary extends RegistryReadBoundary {
  readonly calls: RegistryReconcileQuery[];
}

/**
 * Deterministic stand-in for tests and recorded CLI paths. It performs no I/O;
 * a seeded unavailable operation throws so the caller exercises the
 * `registry-unavailable` branch, and unknown operations resolve to
 * `{ applied:false }` (never a fabricated success).
 */
export function createRecordedRegistryBoundary(
  seed: RecordedRegistryVerdictSeed = {}
): RecordedRegistryBoundary {
  const calls: RegistryReconcileQuery[] = [];
  const unavailable = new Set(seed.unavailable ?? []);
  return Object.freeze({
    calls,
    reconcile(query: RegistryReconcileQuery): RegistryReconcileVerdict {
      calls.push(query);
      if (unavailable.has(query.operationId)) {
        throw new RegistryReadbackUnavailableError(`recorded read-back unavailable for ${query.operationId}`);
      }
      return seed.verdicts?.[query.operationId] ?? { applied: false };
    }
  });
}
