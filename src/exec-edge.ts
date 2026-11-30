// SPDX-License-Identifier: GPL-3.0-or-later
import {
  NPM_CHILD_ENV_ALLOWLIST,
  type NpmExecRequest,
  type NpmProcessCall,
  type NpmProcessResult,
  type NpmProcessRunner
} from './npm-exec.js';
import { createRealNpmPtyRunner } from './npm-pty-runner.js';

/**
 * C-5 CLI edge for `exec -- <npm args>`.
 *
 * This module only builds a pure request for the npm-exec boundary. The
 * default process runner is a recording stand-in: it captures the would-be
 * process call and returns a deterministic mock result. No child process,
 * registry call, provider automation, config mutation, or network write is
 * performed here by default. Manual-only pass-through is deliberately NOT
 * exposed as a CLI flag; it can only be requested programmatically via an
 * injected request.
 *
 * Phase A opt-in: a caller may explicitly request `realExec`, which injects
 * the already-integration-tested PTY runner. It still runs through the same
 * catalog-only, secret-blocking npm-exec boundary, so only supported read-only
 * shapes can launch a real local process. This is NOT Registry authentication
 * and NOT a passkey ceremony — the evidence label becomes 'real-local-process'.
 */

export interface RecordingNpmProcessRunner {
  calls: NpmProcessCall[];
  run: NpmProcessRunner;
}

export interface ExecRouteContext {
  execInputs?: NpmExecRequest;
  execInputsError?: string;
  /** Calls captured by the recording stand-in; no process is launched. */
  calls?: NpmProcessCall[];
}

export interface ExecRouteOptions {
  /** Opt in to a real local npm process through the PTY runner. Default false. */
  realExec?: boolean;
  /**
   * Injectable factory so contract tests stay hermetic (no node-pty child).
   * Defaults to createRealNpmPtyRunner when realExec is on.
   */
  realRunnerFactory?: () => NpmProcessRunner;
}

const ALLOWLISTED_ENV_NAMES = new Set<string>(NPM_CHILD_ENV_ALLOWLIST);

export function createRecordingNpmProcessRunner(): RecordingNpmProcessRunner {
  const calls: NpmProcessCall[] = [];
  const run: NpmProcessRunner = (args, env, options) => {
    calls.push({
      command: 'npm',
      args: [...args],
      env: { ...env },
      options
    });
    const result: NpmProcessResult = {
      stdout: 'mock npm exec boundary: no real process was launched\n',
      stderr: '',
      exitCode: 0
    };
    return result;
  };
  return { calls, run };
}

export function parseExecArgs(args: readonly string[]): string[] {
  if (args[0] !== 'exec' || args[1] !== '--' || args.length < 3) {
    throw new Error('EXEC USAGE ERROR: expected exec -- <npm args> with at least one npm argument');
  }
  return args.slice(2);
}

export function createExecRouteContext(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  runner?: NpmProcessRunner,
  options?: ExecRouteOptions
): ExecRouteContext {
  let npmArgs: string[];
  try {
    npmArgs = parseExecArgs(args);
  } catch (error) {
    return { execInputsError: error instanceof Error ? error.message : String(error) };
  }

  const childEnv: Record<string, string> = {};
  for (const name of ALLOWLISTED_ENV_NAMES) {
    const value = env[name];
    if (typeof value === 'string') childEnv[name] = value;
  }

  let processRunner: NpmProcessRunner;
  let calls: NpmProcessCall[] | undefined;
  let executionMode: 'recorded' | 'real-local' = 'recorded';
  if (runner !== undefined) {
    // Explicit programmatic injection always wins (backwards compatible).
    processRunner = runner;
  } else if (options?.realExec === true) {
    processRunner = (options.realRunnerFactory ?? createRealNpmPtyRunner)();
    executionMode = 'real-local';
  } else {
    const recorder = createRecordingNpmProcessRunner();
    processRunner = recorder.run;
    calls = recorder.calls;
  }
  return {
    execInputs: {
      args: npmArgs,
      env: childEnv,
      npmProcessRunner: processRunner,
      executionMode
    },
    ...(calls === undefined ? {} : { calls })
  };
}
