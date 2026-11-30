// SPDX-License-Identifier: GPL-3.0-or-later
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { NPM_CHILD_ENV_ALLOWLIST } from './npm-exec.js';
import {
  type FsBoundary,
  type GitBoundary,
  type PackBoundary,
  type PackCreationResult,
  type PackDryRunResult,
  type TarballInspectBoundary
} from './preflight.js';
import { containsSecret, redact } from './redact.js';

/**
 * T-12 edge layer: REAL local executors for the injected preflight boundaries.
 *
 * - The native pack executor invokes the installed npm via the T-6 managed-exec
 *   pattern: child_process spawn of the real npm, an allowlisted child
 *   environment (NPM_CHILD_ENV_ALLOWLIST — no NPM_CONFIG_* leaks, no global
 *   config mutation), no patching.
 * - The fs/git/tarball executors are purely local file and git-remote reads.
 * - NOTHING here performs a Registry read or write. Real Registry reads and
 *   Stage/publish invocation stay T-13/real gates; RegistryQueryBoundary has no
 *   native executor in this task on purpose.
 */

class NativePackError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'NativePackError';
  }
}

function buildAllowlistedChildEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of NPM_CHILD_ENV_ALLOWLIST) {
    const value = process.env[name];
    if (value !== undefined && !containsSecret(value)) env[name] = value;
  }
  return env;
}

export interface SpawnOutcome {
  ok: boolean;
  stdout: string;
  stderr: string;
}

/**
 * Injectable spawn seam: production passes the real spawnSync below; tests
 * inject a recording fake (Important-1 negative tests assert ZERO spawns for
 * rejected paths without touching a real child process).
 */
export type NpmSpawnFunction = (
  npmExecutable: string,
  args: readonly string[],
  cwd: string,
  env: Record<string, string>
) => SpawnOutcome;

function defaultNpmSpawn(
  npmExecutable: string,
  args: readonly string[],
  cwd: string,
  env: Record<string, string>,
  usesShell: boolean
): SpawnOutcome {
  // Node 24 emits DEP0190 when an argv array is passed with shell:true. On
  // win32 the shell is still required to reach npm.cmd, so compose the already
  // shell-validated command line explicitly; this keeps spawned CLI stderr
  // free of deprecation noise. POSIX keeps the argv array with shell:false.
  const head = npmExecutable.includes(' ') ? `"${npmExecutable}"` : npmExecutable;
  const command = usesShell ? [head, ...args].join(' ') : npmExecutable;
  const spawnArgs = usesShell ? [] : [...args];
  const result = spawnSync(command, spawnArgs, {
    cwd,
    env,
    encoding: 'utf8',
    shell: usesShell,
    windowsHide: true
  });
  const stdout = typeof result.stdout === 'string' ? result.stdout : '';
  const stderr = typeof result.stderr === 'string' ? result.stderr : '';
  return { ok: result.status === 0, stdout, stderr };
}

/**
 * Important-1 shell-injection guard: with `shell: true` (required on win32 to
 * reach npm.cmd) Node joins args with spaces into a cmd.exe command line, so
 * any shell metacharacter in a caller-controlled path would be interpreted,
 * and cmd.exe splits on newlines even inside quotes, so every C0 control
 * character must be rejected as well.
 * Paths are validated shell-clean BEFORE quoting; quotes alone are NOT enough.
 */
// eslint-disable-next-line no-control-regex -- the whole point of this pattern is to reject control characters
const SHELL_METACHAR_PATTERN = /[\x00-\x1f\x7f&|<>^"%!]/;

export function isShellSafePath(value: string): boolean {
  return value.length > 0 && !SHELL_METACHAR_PATTERN.test(value);
}

function quoteForShell(value: string): string {
  // Validation already removed quotes; wrapping handles paths with spaces.
  return `"${value.replace(/"/g, '')}"`;
}

function parsePackJson(stdout: string): Array<{ filename?: string; files?: Array<{ path?: string }> }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new NativePackError(`npm pack --json output was not valid JSON: ${redact(stdout.slice(0, 200))}`);
  }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list.filter((item): item is { filename?: string; files?: Array<{ path?: string }> } => (
    typeof item === 'object' && item !== null
  ));
}

export interface NativePackExecutorOptions {
  npmExecutable?: string;
  /** Registry env overrides are never forwarded; this flag exists only to make that explicit in tests. */
  allowRegistryEnvForwarding?: false;
  /** Injectable spawn seam for tests; defaults to the real managed spawnSync. */
  spawnImpl?: NpmSpawnFunction;
  /** Injectable platform so quoting tests are host-independent; defaults to process.platform. */
  platform?: NodeJS.Platform;
}

/**
 * REAL native npm pack executor (T-6 managed-exec pattern).
 * `dryRun` runs `npm pack --dry-run --json`; `pack` runs
 * `npm pack --pack-destination <artifactDir> --json` with cwd = packageDir.
 * Automated fake-driven tests never call this against a real npm; the
 * local-fixture contract tests exercise it against a local fixture package
 * only, and unit tests may inject `spawnImpl` to prove the shell-safety guard.
 */
export function createNativePackExecutor(options: NativePackExecutorOptions = {}): PackBoundary {
  const npmExecutable = options.npmExecutable ?? 'npm';
  const env = buildAllowlistedChildEnv();
  // Injected platform keeps quoting AND the shell: decision deterministic on
  // any CI host; production always falls back to the real process.platform.
  const usesShell = (options.platform ?? process.platform) === 'win32';
  const spawn: NpmSpawnFunction = options.spawnImpl
    ?? ((exe, args, cwd, childEnv) => defaultNpmSpawn(exe, args, cwd, childEnv, usesShell));

  const assertShellSafe = (field: string, value: string): void => {
    if (!isShellSafePath(value)) {
      throw new NativePackError(
        `SHELL-UNSAFE PATH: field=${field} contains shell metacharacters or is empty [REDACTED]; no child process was started`
      );
    }
    if (containsSecret(value)) {
      throw new NativePackError(`SHELL-UNSAFE PATH: field=${field} contains a secret sentinel [REDACTED]; no child process was started`);
    }
  };

  const prepareArgs = (args: readonly string[]): string[] => (
    usesShell ? args.map((arg) => (arg.includes(' ') ? quoteForShell(arg) : arg)) : [...args]
  );

  return {
    dryRun(packageDir: string): PackDryRunResult {
      assertShellSafe('packageDir', packageDir);
      const outcome = spawn(npmExecutable, prepareArgs(['pack', '--dry-run', '--json']), packageDir, env);
      if (!outcome.ok) {
        throw new NativePackError(`npm pack --dry-run failed (${redact(outcome.stderr || outcome.stdout).trim().slice(0, 400)})`);
      }
      const packs = parsePackJson(outcome.stdout);
      const fileList = packs.flatMap((pack) => (pack.files ?? []).map((file) => file.path ?? '').filter((path) => path.length > 0));
      const tarballName = packs[0]?.filename;
      return { fileList, ...(tarballName === undefined ? {} : { tarballName }) };
    },
    pack(packageDir: string, artifactDir: string, artifactName: string): PackCreationResult {
      assertShellSafe('packageDir', packageDir);
      assertShellSafe('artifactDir', artifactDir);
      assertShellSafe('artifactName', artifactName);
      const outcome = spawn(
        npmExecutable,
        prepareArgs(['pack', '--pack-destination', artifactDir, '--json']),
        packageDir,
        env
      );
      if (!outcome.ok) {
        throw new NativePackError(`npm pack failed (${redact(outcome.stderr || outcome.stdout).trim().slice(0, 400)})`);
      }
      const packs = parsePackJson(outcome.stdout);
      const filename = packs[0]?.filename ?? artifactName;
      if (filename !== artifactName) {
        // Surface the mismatch; the pure core treats any unexpected artifact
        // location as a substitution attempt and fails closed.
        return { artifactPath: `${artifactDir}/${filename}` };
      }
      return { artifactPath: `${artifactDir}/${artifactName}` };
    }
  };
}

/** REAL local fs boundary: reads and hashes real file bytes; local copy for freezing. */
export function createLocalFsBoundary(): FsBoundary {
  return {
    readFileText(path: string): string | undefined {
      try {
        return readFileSync(path, 'utf8');
      } catch {
        return undefined;
      }
    },
    readFileBytes(path: string): Uint8Array | undefined {
      try {
        return new Uint8Array(readFileSync(path));
      } catch {
        return undefined;
      }
    },
    sha256Hex(path: string): string | undefined {
      try {
        return createHash('sha256').update(readFileSync(path)).digest('hex');
      } catch {
        return undefined;
      }
    },
    freezeFileBytes(sourcePath: string, targetPath: string): boolean {
      try {
        copyFileSync(sourcePath, targetPath);
        return true;
      } catch {
        return false;
      }
    }
  };
}

export interface LocalGitBoundaryOptions {
  cwd: string;
  gitExecutable?: string;
  remoteName?: string;
}

/** REAL local git-remote read (`git remote get-url <name>`); local only, no network. */
export function createLocalGitBoundary(options: LocalGitBoundaryOptions): GitBoundary {
  const gitExecutable = options.gitExecutable ?? 'git';
  const remoteName = options.remoteName ?? 'origin';
  return {
    remoteUrl(): string | undefined {
      const result = spawnSync(gitExecutable, ['remote', 'get-url', remoteName], {
        cwd: options.cwd,
        encoding: 'utf8',
        windowsHide: true
      });
      if (result.status !== 0) return undefined;
      const url = typeof result.stdout === 'string' ? result.stdout.trim() : '';
      return url.length > 0 ? url : undefined;
    }
  };
}

/**
 * REAL local tarball inspector: gunzip + minimal ustar/pax header walk over the
 * frozen .tgz bytes. Purely local file reading — no Registry contact.
 */
export function createNativeTarballInspector(): TarballInspectBoundary {
  return {
    listTarballEntries(path: string): readonly string[] {
      const bytes = readFileSync(path);
      const tar = gunzipSync(Buffer.from(bytes));
      const entries: string[] = [];
      let offset = 0;
      let pendingPaxName: string | undefined;

      const readString = (start: number, length: number): string => (
        tar.subarray(start, start + length).toString('utf8').replace(/\0+$/, '').trim()
      );
      const readOctal = (start: number, length: number): number => {
        const text = readString(start, length).replace(/[^0-7]/g, '');
        return text.length === 0 ? 0 : Number.parseInt(text, 8);
      };

      while (offset + 512 <= tar.length) {
        const header = tar.subarray(offset, offset + 512);
        if (header.every((byte) => byte === 0)) break;
        const nameField = readString(offset, 100);
        const size = readOctal(offset + 124, 12);
        const typeflag = String.fromCharCode(header[156] ?? 48);
        const prefixField = readString(offset + 345, 155);
        const dataStart = offset + 512;
        const dataBlocks = Math.ceil(size / 512);

        if (typeflag === 'x' || typeflag === 'g') {
          // PAX header: extract an overriding path record ("<len> path=<value>\n").
          if (typeflag === 'x') {
            const payload = tar.subarray(dataStart, dataStart + size).toString('utf8');
            const pathMatch = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(payload);
            pendingPaxName = pathMatch?.[1];
          }
        } else if (typeflag === '0' || typeflag === '\0' || typeflag === '5') {
          let name = pendingPaxName ?? (prefixField.length > 0 ? `${prefixField}/${nameField}` : nameField);
          pendingPaxName = undefined;
          name = normalized(name);
          if (name.length > 0) entries.push(name);
        } else {
          pendingPaxName = undefined;
        }

        offset = dataStart + dataBlocks * 512;
      }
      return entries;
    }
  };
}

function normalized(value: string): string {
  return value.replace(/\\/g, '/');
}
