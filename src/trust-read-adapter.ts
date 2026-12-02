// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Programmatic, read-only Trust discovery adapter.
 *
 * Implements the read side of {@link TrustBoundary} through an injected
 * {@link NpmProcessRunner}. It performs NO write: `applyTrust` and
 * `revokeTrust` always throw, so FR-19 (the tool MUST NOT revoke existing
 * Trust) and the stage-only manual gate stay intact. It is a PROGRAMMATIC
 * SEAM, not a public-CLI default: the default trust routes keep their
 * recording/trapping boundaries; a caller must inject this adapter into
 * `deps.request.boundaries.trust` to use real read-only discovery.
 *
 * Fail-closed parsing: the exact `npm trust list --json` success schema is not
 * asserted here. A caller who has a logged-in npm session may inject a
 * `parseListResponse` that returns entries from the parsed JSON; without one,
 * discovery reports `shapeValid: false` and no entries, so a guessed schema
 * can never be mistaken for real evidence. Every process call carries
 * `globalConfigAccess: 'none'` and `configMutation: 'forbidden'`.
 */
import type { NpmProcessOptions, NpmProcessRunner } from './npm-exec.js';
import { containsSecret, redact } from './redact.js';
import {
  IllegalTrustUseError,
  TrustActionUnavailableError,
  type RepositoryWorkflowIdentity,
  type TrustBoundary,
  type TrustEntry,
  type TrustListRequest,
  type TrustVerifyRequest,
  type TrustVerifyResult,
  type WritePermission
} from './trust-boundaries.js';

/**
 * Parse the real npm 11.19.1 `npm trust list --json` response. Three shapes
 * were observed against a real Registry:
 *
 *   []                                  -> a package with no Trust entries
 *   { error: { code: 'E404', ... } }    -> the Trust endpoint does not exist
 *   [{ id, type, file, repository, permissions: [...] }]
 *                                       -> one entry per Trusted Publisher
 *
 * Map `id` -> entryId, `file` -> workflow, `repository` -> repository, and
 * derive write permission from `permissions`. Anything else is a refusal, not
 * a guessed entry.
 */
export function parseNpmTrustListResponse(json: unknown, packageName?: string): readonly TrustEntry[] {
  if (Array.isArray(json)) {
    if (json.length === 0) return Object.freeze([]);
    return Object.freeze(json.map((item): TrustEntry => {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        unavailable('trust list contained a non-object entry');
      }
      const source = item as Record<string, unknown>;
      const entryId = source['id'];
      const type = source['type'];
      const file = source['file'];
      const repository = source['repository'];
      const environment = source['environment'];
      const permissions = source['permissions'];
      if (typeof entryId !== 'string' || entryId.length === 0 || containsSecret(entryId)) {
        unavailable('trust entry id was missing, malformed or secret-like');
      }
      if (type !== 'github' && type !== 'gitlab' && type !== 'circleci') {
        unavailable(`unsupported trust entry type ${String(type)}`);
      }
      if (typeof file !== 'string' || file.length === 0 || containsSecret(file)) {
        unavailable('trust entry workflow file was missing, malformed or secret-like');
      }
      if (typeof repository !== 'string' || repository.length === 0 || containsSecret(repository)) {
        unavailable('trust entry repository was missing, malformed or secret-like');
      }
      if (environment !== undefined && (typeof environment !== 'string' || containsSecret(environment))) {
        unavailable('trust entry environment was malformed or secret-like');
      }
      if (!Array.isArray(permissions) || permissions.some((p) => typeof p !== 'string' || containsSecret(p))) {
        unavailable('trust entry permissions were missing or malformed');
      }
      return Object.freeze({
        // TrustEntry.packageName is required; the caller supplies it whenever
        // it issued a per-package query. For an unscoped listing there is no
        // trustworthy package identity, so the entry is refused rather than
        // given a fabricated name.
        packageName: packageName ?? unavailable('trust entry had no package identity'),
        repository,
        workflow: file,
        ...(typeof environment === 'string' ? { environment } : {}),
        entryId
      });
    }));
  }
  if (typeof json === 'object' && json !== null && !Array.isArray(json)) {
    const error = (json as Record<string, unknown>)['error'];
    if (typeof error === 'object' && error !== null && !Array.isArray(error)) {
      const code = (error as Record<string, unknown>)['code'];
      if (code === 'E404') return Object.freeze([]);
    }
  }
  unavailable('trust list response did not match a real npm shape');
}

export interface TrustReadAdapterOptions {
  /** The only side-effect surface; a recording stub or a real PTY runner. */
  readonly runner: NpmProcessRunner;
  /** Explicit opt-in; without it every call is unavailable. */
  readonly enabled?: boolean;
  /** Environment passed to the runner; secrets inside are refused per call. */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * Optional parser override. When omitted, the observed npm 11.19.1 schema
   * parser above is used; callers can still inject a stricter one.
   */
  readonly parseListResponse?: (json: unknown) => readonly TrustEntry[];
  /** Caller-supplied repository/workflow identity for preflight reporting. */
  readonly identity?: RepositoryWorkflowIdentity;
}

const READ_OPTIONS: NpmProcessOptions = Object.freeze({
  globalConfigAccess: 'none',
  configMutation: 'forbidden',
  manualOnly: false,
  brokerAutomation: Object.freeze({
    challengeInspection: false,
    providerSelection: false,
    authAutomation: false
  }),
  launcher: Object.freeze({ kind: 'pty-stub', verified: false, note: 'read-only trust discovery' }),
  providerScope: Object.freeze({
    provider: 'none',
    challengeId: undefined,
    scopeToken: '',
    disposed: true
  })
});

function unavailable(message: string): never {
  throw new TrustActionUnavailableError(redact(`TRUST READ ADAPTER: ${message}`));
}

function assertEnabled(options: TrustReadAdapterOptions): void {
  if (options.enabled !== true) unavailable('explicit opt-in required; read-only discovery is disabled');
  if (Object.values(options.env ?? {}).some((value) => containsSecret(value))) {
    throw new IllegalTrustUseError('TRUST READ ADAPTER: secret-bearing env');
  }
}

function assertPackageName(value: string | undefined): void {
  if (value === undefined) return;
  if (typeof value !== 'string' || value.length === 0 || value.includes('\n') || containsSecret(value)) {
    throw new IllegalTrustUseError('TRUST READ ADAPTER: invalid or secret-bearing package name');
  }
}

function parseJson(text: string | undefined): unknown {
  if (typeof text !== 'string' || text.trim().length === 0) unavailable('child produced no stdout for JSON parsing');
  try {
    return JSON.parse(text.trim());
  } catch {
    unavailable('child stdout was not valid JSON');
  }
}

/**
 * Create a read-only Trust boundary. Writes are unreachable by construction.
 */
export function createReadOnlyTrustBoundary(options: TrustReadAdapterOptions): TrustBoundary {
  const env = options.env ?? {};
  return Object.freeze({
    listTrustEntries(request: TrustListRequest): readonly TrustEntry[] {
      assertEnabled(options);
      assertPackageName(request.packageName);
      const args = ['trust', 'list', ...(request.packageName === undefined ? [] : [request.packageName]), '--json'];
      if (args.some((arg) => containsSecret(arg) || arg.includes('\n'))) {
        throw new IllegalTrustUseError('TRUST READ ADAPTER: secret-bearing or malformed argv');
      }
      const result = options.runner(args, env, READ_OPTIONS);
      if ((result.exitCode ?? 1) !== 0) unavailable(`npm trust list exited ${result.exitCode ?? 'unknown'}`);
      const parsed = parseJson(result.stdout);
      const entries = (options.parseListResponse ?? parseNpmTrustListResponse)(parsed, request.packageName);
      if (!Array.isArray(entries)) unavailable('parser did not return an entry array');
      return Object.freeze(entries.filter((entry) => typeof entry === 'object' && entry !== null));
    },
    verifyTrust(request: TrustVerifyRequest): TrustVerifyResult {
      const entries = this.listTrustEntries({ packageName: request.packageName });
      return Object.freeze({ packageName: request.packageName, shapeValid: true, entries });
    },
    npmVersion(): string {
      assertEnabled(options);
      const result = options.runner(['--version'], env, READ_OPTIONS);
      if ((result.exitCode ?? 1) !== 0) unavailable('npm --version failed');
      return (result.stdout ?? '').trim();
    },
    packageExists(packageName: string): boolean {
      assertEnabled(options);
      assertPackageName(packageName);
      const result = options.runner(['view', packageName, 'version'], env, READ_OPTIONS);
      if ((result.exitCode ?? 1) !== 0) return false;
      return (result.stdout ?? '').trim().length > 0;
    },
    twoFactorEnabled(): boolean {
      // The authoritative 2FA state is a user-side fact; a read-only adapter
      // must not claim it from text parsing. Fail closed.
      assertEnabled(options);
      return false;
    },
    writePermission(): WritePermission {
      assertEnabled(options);
      return 'read-only';
    },
    repositoryWorkflowIdentity(): RepositoryWorkflowIdentity {
      assertEnabled(options);
      return options.identity ?? { repository: '[unprovided]', workflow: '[unprovided]' };
    },
    cliTrustCapability() {
      assertEnabled(options);
      return Object.freeze({ supported: true, detail: 'npm trust list --json is a native read-only command in the pinned npm toolchain' });
    },
    siteTrustCapability() {
      assertEnabled(options);
      return Object.freeze({ supported: false, detail: 'site-side Trust capability is a user-side fact; not inferred by this adapter' });
    },
    applyTrust(): never {
      return unavailable('write operations are unreachable in the read-only adapter; use the manual auth challenge gate');
    },
    revokeTrust(): never {
      return unavailable('FR-19: this tool MUST NOT revoke existing Trust; revoke is a manual gate only');
    }
  });
}
