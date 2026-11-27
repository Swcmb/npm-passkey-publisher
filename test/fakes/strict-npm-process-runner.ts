// SPDX-License-Identifier: GPL-3.0-or-later
import {
  type NpmProcessCall,
  type NpmProcessResult,
  type NpmProcessRunner
} from '../../src/npm-exec.js';
import { TEST_SENTINELS } from './strict-keepass-cli.js';

export class NpmBoundaryError extends Error {}

export interface StrictNpmProcessRunnerOptions {
  allowedArgv?: readonly (readonly string[])[];
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  forbidden?: readonly string[];
  resultFor?: (call: NpmProcessCall, index: number) => NpmProcessResult;
}

export interface StrictNpmProcessRunner {
  calls: NpmProcessCall[];
  configCalls: string[];
  run: NpmProcessRunner;
}

const ALLOWED_ENV_NAMES = new Set([
  'PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
  'TMPDIR', 'TEMP', 'TMP', 'TERM', 'CI', 'GITHUB_ACTIONS', 'RUNNER_TEMP',
  'SYSTEMROOT', 'COMSPEC'
]);

const SECRET_ENV_NAME_PATTERN = /(?:PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|OTP|CREDENTIAL|AUTH|API[-_]?KEY|BEARER|COOKIE|ASSERTION|PRIVATE[-_]?KEY|NPM_CONFIG)/i;

function sameArgv(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export function createStrictNpmProcessRunner(options: StrictNpmProcessRunnerOptions = {}): StrictNpmProcessRunner {
  const calls: NpmProcessCall[] = [];
  const configCalls: string[] = [];
  const forbidden = options.forbidden ?? Object.values(TEST_SENTINELS);

  const run: NpmProcessRunner = (args, env, processOptions) => {
    const call: NpmProcessCall = {
      command: 'npm',
      args: [...args],
      env: { ...env },
      options: processOptions
    };
    calls.push(call);

    const serializedCall = JSON.stringify(call);
    for (const sentinel of forbidden) {
      if (serializedCall.includes(sentinel)) {
        throw new NpmBoundaryError(`secret sentinel reached npm process boundary: ${sentinel}`);
      }
    }

    if (options.allowedArgv && !options.allowedArgv.some((allowed) => sameArgv(allowed, args))) {
      throw new NpmBoundaryError(`unlisted npm argv reached process boundary: ${JSON.stringify(args)}`);
    }

    if (processOptions.globalConfigAccess !== 'none' || processOptions.configMutation !== 'forbidden') {
      configCalls.push('global-config-access');
      throw new NpmBoundaryError('global npm config access attempted at process boundary');
    }

    if (processOptions.brokerAutomation.challengeInspection
      || processOptions.brokerAutomation.providerSelection
      || processOptions.brokerAutomation.authAutomation) {
      throw new NpmBoundaryError('broker automation reached npm process boundary');
    }

    if (processOptions.launcher.kind !== 'pty-stub' || processOptions.launcher.verified !== false) {
      throw new NpmBoundaryError('unverified launcher contract reached npm process boundary');
    }

    for (const [name, value] of Object.entries(env)) {
      if (!ALLOWED_ENV_NAMES.has(name)) {
        throw new NpmBoundaryError(`non-allowlisted env reached npm process boundary: ${name}`);
      }
      if (SECRET_ENV_NAME_PATTERN.test(name) && value) {
        throw new NpmBoundaryError(`secret-bearing env reached npm process boundary: ${name}`);
      }
    }

    const result = options.resultFor?.(call, calls.length - 1) ?? {
      stdout: options.stdout ?? '',
      stderr: options.stderr ?? '',
      exitCode: options.exitCode ?? 0
    };
    const serializedResult = JSON.stringify(result);
    for (const sentinel of forbidden) {
      if (serializedResult.includes(sentinel)) {
        throw new NpmBoundaryError(`sentinel-bearing child stdio reached npm boundary: ${sentinel}`);
      }
    }
    return result;
  };

  return { calls, configCalls, run };
}
