// SPDX-License-Identifier: GPL-3.0-or-later
import type { RouteDependencies } from '../../src/challenge-router.js';

export const AUTH_PROBE_NOW = Date.parse('2026-11-27T17:40:00.000Z');

export interface StrictAuthProbeOptions {
  argv?: readonly string[];
  env?: Readonly<Record<string, string>>;
  securePromptValue?: string;
}

export interface StrictAuthProbe {
  /** Every dependency touch is recorded; external calls are named EXTERNAL:*. */
  calls: string[];
  deps: RouteDependencies;
  nonScopeCalls: () => string[];
}

/**
 * Strict fake for auth self-test dependencies. Provider scopes are local objects
 * only; any credential, process, or network boundary is recorded as an external
 * call so tests can prove it stayed at zero.
 */
export function createStrictAuthProbe(options: StrictAuthProbeOptions = {}): StrictAuthProbe {
  const calls: string[] = [];
  return {
    calls,
    nonScopeCalls: () => calls.filter((call) => !call.startsWith('scope:') && !call.startsWith('dispose:')),
    deps: {
      argv: options.argv ?? Object.freeze([]),
      env: options.env ?? Object.freeze({}),
      reuseSession: () => {
        calls.push('EXTERNAL:reuse-session');
        return { ok: true };
      },
      readTotp: () => {
        calls.push('EXTERNAL:read-totp');
        return { ok: true };
      },
      securePrompt: () => {
        calls.push('EXTERNAL:secure-prompt');
        return options.securePromptValue ?? 'self-test-placeholder';
      },
      createProviderScope: (provider) => {
        calls.push(`scope:${provider}`);
        const scope = { disposed: false, provider };
        return {
          scope,
          dispose: () => {
            calls.push(`dispose:${provider}`);
            scope.disposed = true;
          }
        };
      },
      now: () => AUTH_PROBE_NOW
    }
  };
}
