// SPDX-License-Identifier: GPL-3.0-or-later
import childProcess from 'node:child_process';
import { EXIT_CODES } from './exit-codes.js';
import type { KeepassCliCall, KeepassCliRunner, KeepassCliRunResult } from './keepass-adapter.js';
import { redact } from './redact.js';

const CLI_TIMEOUT_MS = 5000;

interface ExecFailure {
  stdout?: unknown;
  stderr?: unknown;
  status?: unknown;
}

function redactedText(value: unknown): string | undefined {
  return typeof value === 'string' ? redact(value) : undefined;
}

/**
 * Real, opt-in KeePassXC CLI boundary. There is no shell and no stdin field:
 * argv comes only from the adapter and the child receives exactly the
 * adapter-supplied env object. Enablement flags, keyfile paths and secrets are
 * never added here, and no config or npm state is mutated.
 */
export function createRealKeepassCliRunner(): KeepassCliRunner {
  return (call: KeepassCliCall): KeepassCliRunResult => {
    try {
      const stdout = childProcess.execFileSync(call.cliPath, [...call.argv], {
        encoding: 'utf8',
        timeout: CLI_TIMEOUT_MS,
        windowsHide: true,
        env: { ...call.env }
      });
      return { stdout: redact(stdout), exitCode: EXIT_CODES.success };
    } catch (error) {
      // execFileSync throws on a non-zero exit and on spawn failure. Keep only
      // structured fields so the adapter can map the exit status; the raw error
      // message is deliberately discarded because it may contain argv/secret text.
      const failure = (error ?? {}) as ExecFailure;
      const stdout = redactedText(failure.stdout);
      const stderr = redactedText(failure.stderr);
      const status = typeof failure.status === 'number' ? failure.status : undefined;
      return {
        ...(stdout === undefined ? {} : { stdout }),
        ...(stderr === undefined ? {} : { stderr }),
        exitCode: status ?? EXIT_CODES.operationalFailure
      };
    }
  };
}
