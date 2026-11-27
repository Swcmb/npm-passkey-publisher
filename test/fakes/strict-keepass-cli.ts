// SPDX-License-Identifier: GPL-3.0-or-later
import {
  type KeepassCliCall,
  type KeepassCliRunner,
  type KeepassCliRunResult
} from '../../src/keepass-adapter.js';

export const TEST_SENTINELS = Object.freeze({
  openai: 'sk-security-secret0123456789',
  github: 'ghp_securitysecret0123456789',
  google: 'AIzaSyD-securitysecret0123456789',
  aws: 'AKIASECURITYSECRET012345',
  slack: 'xoxb-123456789012-securitysecret',
  jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzZWN1cml0eSJ9.signature'
});

export class SecretBoundaryError extends Error {}

export interface StrictKeepassCliOptions {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  forbidden?: readonly string[];
  resultFor?: (call: KeepassCliCall, index: number) => KeepassCliRunResult;
}

export interface StrictKeepassCli {
  calls: KeepassCliCall[];
  run: KeepassCliRunner;
}

export function createStrictKeepassCli(options: StrictKeepassCliOptions = {}): StrictKeepassCli {
  const calls: KeepassCliCall[] = [];
  const forbidden = options.forbidden ?? Object.values(TEST_SENTINELS);

  const run: KeepassCliRunner = (call) => {
    calls.push(call);
    const serialized = JSON.stringify(call);
    for (const sentinel of forbidden) {
      if (serialized.includes(sentinel)) {
        throw new SecretBoundaryError(`secret sentinel reached CLI boundary: ${sentinel}`);
      }
    }
    if ('stdin' in (call as unknown as Record<string, unknown>)) {
      throw new SecretBoundaryError('secret-bearing stdin reached CLI boundary');
    }
    for (const [name, value] of Object.entries(call.env ?? {})) {
      if (/password|passwd|pw|passphrase|secret|token|credential/i.test(name) && value) {
        throw new SecretBoundaryError(`secret-bearing env reached CLI boundary: ${name}`);
      }
    }
    return options.resultFor?.(call, calls.length - 1) ?? {
      stdout: options.stdout ?? '',
      stderr: options.stderr ?? '',
      exitCode: options.exitCode ?? 0
    };
  };

  return { calls, run };
}
