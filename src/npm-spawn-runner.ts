// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Synchronous npm runner for read-only queries.
 *
 * The PTY runner exists for interactive ceremonies (it must keep a pseudo
 * terminal open for a 2FA challenge). A read-only `npm stage view --json` has no
 * such need, and driving it through a PTY makes it wait for a terminal that
 * never closes — observed as a hard timeout. This runner is the plain,
 * non-interactive counterpart: it spawns npm, waits for exit, and returns the
 * captured output.
 *
 * Boundaries are the same as every other runner: secret-bearing argv or env is
 * refused before spawning, config mutation is forbidden, and a timeout or a
 * spawn failure is an operational error rather than a fabricated success.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { containsSecret, redact } from './redact.js';
import { EXIT_CODES } from './exit-codes.js';
import { resolveNpmPath } from './npm-pty-runner.js';
import type { NpmProcessResult, NpmProcessRunner } from './npm-exec.js';

/**
 * Prefer running npm's JavaScript entry point with the current Node binary.
 * Spawning `npm.cmd` without a shell fails on Windows (Node refuses .cmd
 * directly), and enabling a shell would concatenate argv instead of escaping
 * it. Driving npm-cli.js sidesteps both problems.
 */
function resolveNpmInvocation(parentEnv: NodeJS.ProcessEnv): { command: string; prefix: string[]; shell: boolean } {
  const cli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (existsSync(cli)) return { command: process.execPath, prefix: [cli], shell: false };
  const npmPath = resolveNpmPath({ parentEnv });
  return { command: npmPath, prefix: [], shell: process.platform === 'win32' };
}

export interface RealNpmSpawnRunnerOptions {
  /** Hard ceiling for one query; defaults to 30s. */
  readonly timeoutMs?: number;
  /** Parent environment to draw PATH/SystemRoot from; defaults to process.env. */
  readonly parentEnv?: NodeJS.ProcessEnv;
}

const BASE_ENV_KEYS = ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA'] as const;

function reject(reason: string): NpmProcessResult {
  return { stderr: `NPM SPAWN REJECTED: ${redact(reason)}`, exitCode: EXIT_CODES.policyBlock };
}

function operational(reason: string): NpmProcessResult {
  return { stderr: `NPM SPAWN OPERATIONAL FAILURE: ${redact(reason)}`, exitCode: EXIT_CODES.operationalFailure };
}

export function createRealNpmSpawnRunner(options: RealNpmSpawnRunnerOptions = {}): NpmProcessRunner {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const parentEnv = options.parentEnv ?? process.env;
  return (args, env, processOptions): NpmProcessResult => {
    if (processOptions.globalConfigAccess !== 'none' || processOptions.configMutation !== 'forbidden') {
      return reject('config access or mutation was requested');
    }
    if (args.some((arg) => typeof arg !== 'string' || arg.includes('\n') || containsSecret(arg))) {
      return reject('secret-bearing or malformed argv');
    }
    const childEnv: Record<string, string> = {};
    for (const key of BASE_ENV_KEYS) {
      const value = parentEnv[key];
      if (typeof value === 'string' && value.length > 0) childEnv[key] = value;
    }
    for (const [name, value] of Object.entries(env)) {
      if (containsSecret(value)) return reject(`secret-bearing environment value for ${name}`);
      childEnv[name] = value;
    }

    // Resolve npm to an executable without a shell where possible: passing argv
    // through `shell: true` concatenates instead of escaping.
    const invocation = resolveNpmInvocation(parentEnv);
    const result = spawnSync(invocation.command, [...invocation.prefix, ...args], {
      encoding: 'utf8',
      timeout: timeoutMs,
      env: childEnv,
      shell: invocation.shell,
      windowsHide: true
    });
    if (result.error !== undefined && result.error !== null) {
      const code = (result.error as NodeJS.ErrnoException).code;
      if (code === 'ETIMEDOUT') return operational(`npm timed out after ${timeoutMs}ms`);
      return operational(`npm could not be spawned (${code ?? 'unknown'})`);
    }
    const stdout = typeof result.stdout === 'string' ? result.stdout : '';
    const stderr = typeof result.stderr === 'string' ? result.stderr : '';
    return {
      stdout,
      stderr,
      exitCode: result.status ?? 1
    };
  };
}
