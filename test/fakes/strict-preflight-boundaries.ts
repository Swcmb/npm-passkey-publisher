// SPDX-License-Identifier: GPL-3.0-or-later
import { createHash } from 'node:crypto';
import {
  type FsBoundary,
  type GitBoundary,
  type PackBoundary,
  type PackCreationResult,
  type PackDryRunResult,
  type PreflightClock,
  type RegistryQueryBoundary,
  type RegistryQueryResult,
  RegistryQueryUnavailableError,
  type TarballInspectBoundary
} from '../../src/preflight.js';
import { TEST_SENTINELS, SecretBoundaryError } from './strict-keepass-cli.js';

/**
 * ACTIVE strict boundaries for T-12 preflight tests.
 *
 * Contract (T-3/T-9/T-11 lesson): every fake RECORDS each call and THROWS a
 * SecretBoundaryError when a secret sentinel appears in the ARGUMENTS a caller
 * sends toward the boundary. Fixture DATA returned by a fake (dry-run file
 * lists, tarball entries, registry responses, git remotes) is deliberately NOT
 * sentinel-checked here: that data models untrusted external content whose
 * scanning is a core responsibility under test — a fake must not swallow the
 * very failure the core is required to catch.
 */

export interface StrictFsBoundary extends FsBoundary {
  /** Fake-only seeding hook (used by pack fakes and tamper tests). */
  seedFile(path: string, bytes: Uint8Array | string): void;
  /** Every recorded boundary call. */
  calls: Array<{ kind: 'read-text' | 'read-bytes' | 'sha256' | 'freeze'; path: string; target?: string }>;
}

export function createStrictFsBoundary(seed: Readonly<Record<string, Uint8Array | string>> = {}): StrictFsBoundary {
  const files = new Map<string, Uint8Array>();
  const calls: StrictFsBoundary['calls'] = [];

  const toBytes = (value: Uint8Array | string): Uint8Array => (
    typeof value === 'string' ? new TextEncoder().encode(value) : value
  );

  for (const [path, value] of Object.entries(seed)) files.set(path, toBytes(value));

  const assertPathClean = (path: string, kind: string): void => {
    for (const sentinel of Object.values(TEST_SENTINELS)) {
      if (path.includes(sentinel)) {
        throw new SecretBoundaryError(`secret sentinel reached fs boundary (${kind}): ${sentinel}`);
      }
    }
  };

  return {
    calls,
    seedFile(path: string, bytes: Uint8Array | string): void {
      files.set(path, toBytes(bytes));
    },
    readFileText(path: string): string | undefined {
      assertPathClean(path, 'read-text');
      calls.push({ kind: 'read-text', path });
      const bytes = files.get(path);
      return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
    },
    readFileBytes(path: string): Uint8Array | undefined {
      assertPathClean(path, 'read-bytes');
      calls.push({ kind: 'read-bytes', path });
      return files.get(path);
    },
    sha256Hex(path: string): string | undefined {
      assertPathClean(path, 'sha256');
      calls.push({ kind: 'sha256', path });
      const bytes = files.get(path);
      if (bytes === undefined) return undefined;
      return createHash('sha256').update(bytes).digest('hex');
    },
    freezeFileBytes(sourcePath: string, targetPath: string): boolean {
      assertPathClean(sourcePath, 'freeze-source');
      assertPathClean(targetPath, 'freeze-target');
      calls.push({ kind: 'freeze', path: sourcePath, target: targetPath });
      const bytes = files.get(sourcePath);
      if (bytes === undefined) return false;
      files.set(targetPath, bytes);
      return true;
    }
  };
}

export interface StrictPackBoundary extends PackBoundary {
  calls: Array<{ kind: 'dry-run' | 'pack'; packageDir: string; artifactDir?: string; artifactName?: string }>;
}

export interface StrictPackBoundaryOptions {
  dryRunFiles?: readonly string[];
  dryRunTarballName?: string;
  /** artifact path (normalized `${artifactDir}/${artifactName}`) -> bytes written on pack. */
  packFiles?: Readonly<Record<string, Uint8Array | string>>;
  /** Simulate pack reporting an unexpected artifact location (substitution attempt). */
  packResultOverride?: { artifactPath: string };
  dryRunError?: Error;
  packError?: Error;
  /** Strict fs fake to seed with the packed bytes. */
  fsToSeed?: StrictFsBoundary;
}

export function createStrictPackBoundary(options: StrictPackBoundaryOptions = {}): StrictPackBoundary {
  const calls: StrictPackBoundary['calls'] = [];

  const assertArgsClean = (values: readonly string[]): void => {
    for (const value of values) {
      for (const sentinel of Object.values(TEST_SENTINELS)) {
        if (value.includes(sentinel)) {
          throw new SecretBoundaryError(`secret sentinel reached pack boundary: ${sentinel}`);
        }
      }
    }
  };

  return {
    calls,
    dryRun(packageDir: string): PackDryRunResult {
      assertArgsClean([packageDir]);
      calls.push({ kind: 'dry-run', packageDir });
      if (options.dryRunError) throw options.dryRunError;
      return {
        fileList: [...(options.dryRunFiles ?? [])],
        ...(options.dryRunTarballName === undefined ? {} : { tarballName: options.dryRunTarballName })
      };
    },
    pack(packageDir: string, artifactDir: string, artifactName: string): PackCreationResult {
      assertArgsClean([packageDir, artifactDir, artifactName]);
      calls.push({ kind: 'pack', packageDir, artifactDir, artifactName });
      if (options.packError) throw options.packError;
      const artifactPath = `${artifactDir}/${artifactName}`;
      const bytes = options.packFiles?.[artifactPath];
      if (bytes === undefined) {
        throw new Error(`STRICT PACK FAKE: no configured bytes for artifact path ${artifactPath}`);
      }
      options.fsToSeed?.seedFile(artifactPath, bytes);
      if (options.packResultOverride) return { ...options.packResultOverride };
      return { artifactPath };
    }
  };
}

export interface StrictRegistryQueryBoundary extends RegistryQueryBoundary {
  calls: Array<{ name: string; registryUrl: string }>;
}

export interface StrictRegistryQueryOptions {
  responses?: Readonly<Record<string, RegistryQueryResult>>;
  defaultResponse?: RegistryQueryResult;
  /** Package names whose query throws RegistryQueryUnavailableError (simulates registry read failure). */
  unavailableFor?: readonly string[];
}

export function createStrictRegistryQueryBoundary(options: StrictRegistryQueryOptions = {}): StrictRegistryQueryBoundary {
  const calls: StrictRegistryQueryBoundary['calls'] = [];

  const assertArgsClean = (values: readonly string[]): void => {
    for (const value of values) {
      for (const sentinel of Object.values(TEST_SENTINELS)) {
        if (value.includes(sentinel)) {
          throw new SecretBoundaryError(`secret sentinel reached registry query boundary: ${sentinel}`);
        }
      }
    }
  };

  return {
    calls,
    query(name: string, registryUrl: string): RegistryQueryResult {
      assertArgsClean([name, registryUrl]);
      calls.push({ name, registryUrl });
      if (options.unavailableFor?.includes(name)) throw new RegistryQueryUnavailableError();
      const response = options.responses?.[name] ?? options.defaultResponse;
      if (response === undefined) {
        throw new Error(`STRICT REGISTRY FAKE: no configured response for ${name}`);
      }
      return response;
    }
  };
}

export interface StrictGitBoundary extends GitBoundary {
  calls: string[];
}

export interface StrictGitBoundaryOptions {
  remoteUrl?: string;
  perRemote?: Readonly<Record<string, string>>;
}

export function createStrictGitBoundary(options: StrictGitBoundaryOptions = {}): StrictGitBoundary {
  const calls: string[] = [];
  return {
    calls,
    remoteUrl(remoteName = 'origin'): string | undefined {
      calls.push(remoteName);
      return options.perRemote?.[remoteName] ?? options.remoteUrl;
    }
  };
}

export interface StrictTarballInspectBoundary extends TarballInspectBoundary {
  calls: string[];
}

export interface StrictTarballInspectOptions {
  entriesFor?: Readonly<Record<string, readonly string[]>>;
  defaultEntries?: readonly string[];
}

export function createStrictTarballInspectBoundary(options: StrictTarballInspectOptions = {}): StrictTarballInspectBoundary {
  const calls: string[] = [];
  return {
    calls,
    listTarballEntries(path: string): readonly string[] {
      calls.push(path);
      const entries = options.entriesFor?.[path] ?? options.defaultEntries;
      if (entries === undefined) {
        throw new Error(`STRICT INSPECT FAKE: no configured entries for ${path}`);
      }
      return [...entries];
    }
  };
}

/** Deterministic injectable preflight clock. */
export class FakePreflightClock implements PreflightClock {
  private currentMs: number;

  public constructor(startMs = 1_760_000_000_000) {
    this.currentMs = startMs;
  }

  public now(): Date {
    return new Date(this.currentMs);
  }

  public advance(ms: number): void {
    this.currentMs += ms;
  }
}
