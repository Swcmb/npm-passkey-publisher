// SPDX-License-Identifier: GPL-3.0-or-later
import {
  NPM_CHILD_ENV_ALLOWLIST,
  type NpmExecRequest,
  type NpmProcessCall,
  type NpmProcessResult,
  type NpmProcessRunner
} from './npm-exec.js';

/**
 * C-5 CLI edge for `exec -- <npm args>`.
 *
 * This module only builds a pure request for the npm-exec boundary. The
 * default process runner is a recording stand-in: it captures the would-be
 * process call and returns a deterministic mock result. No child process,
 * registry call, provider automation, config mutation, or network write is
 * performed here. Manual-only pass-through is deliberately NOT exposed as a
 * CLI flag; it can only be requested programmatically via an injected request.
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
  runner?: NpmProcessRunner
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
  if (runner === undefined) {
    const recorder = createRecordingNpmProcessRunner();
    processRunner = recorder.run;
    calls = recorder.calls;
  } else {
    processRunner = runner;
  }
  return {
    execInputs: {
      args: npmArgs,
      env: childEnv,
      npmProcessRunner: processRunner
    },
    ...(calls === undefined ? {} : { calls })
  };
}
