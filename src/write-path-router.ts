// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Risk-class routing executor for the P1 batch write-path skeleton.
 *
 * This is a STRUCTURAL SEAM, not an enabled write path. It composes two already-
 * existing executors behind one {@link OperationExecutor}:
 *
 * - read-only operations go to the injected read executor (the catalog
 *   executor, which itself only runs supported read-only catalog shapes);
 * - state-changing / destructive operations go to the injected write executor
 *   (the human-gated executor) ONLY when the policy gate is open AND an
 *   authorized write executor was supplied.
 *
 * The router itself never spawns a process, never opens a browser, and never
 * invents npm argv. It does not weaken the human-in-the-loop boundary: any real
 * write still has to pass through `runRealChallenge` in the human-gated
 * executor, where a HUMAN confirms the passkey. UIA automation remains frozen.
 *
 * Fail-closed defaults:
 * - no `NPM_PASSKEY_BATCH_WRITE=1` -> every write is blockedByPolicy;
 * - `NPM_PASSKEY_BATCH_WRITE=1` without `NPM_PASSKEY_REAL_CHALLENGE=1` -> still
 *   blocked (dual gate: the challenge gate is the human-confirmation guarantee);
 * - gate open but no write executor injected -> blocked (the public CLI never
 *   injects one, and no argv is synthesized from a manifest/catalog shape).
 *
 * Every blocked decision is fully redacted and never reaches either executor.
 */
import { REAL_CHALLENGE_ENV } from './real-challenge.js';
import { redact } from './redact.js';
import type { ExecuteRequest, ExecuteResult, OperationExecutor } from './scheduler.js';

/** Additional opt-in for routing writes. The challenge gate is required too. */
export const BATCH_WRITE_ENV = 'NPM_PASSKEY_BATCH_WRITE';

export interface WritePathPolicy {
  /** True only when both the batch-write opt-in and the challenge gate are on. */
  readonly allowWrites: boolean;
}

export interface WritePathRouterOptions {
  /** Receives read-only operations. Never substituted for the write executor. */
  readonly readExecutor: OperationExecutor;
  /**
   * Receives write operations only when the policy gate is open. The public CLI
   * deliberately supplies none; an authorized programmatic caller may inject
   * one (e.g. a human-gated executor it configured itself).
   */
  readonly writeExecutor?: OperationExecutor;
  readonly policy: WritePathPolicy;
}

function blocked(summary: string): ExecuteResult {
  return Object.freeze({ outcome: 'blockedByPolicy' as const, summary: redact(summary) });
}

/**
 * Read both gates from the environment. `NPM_PASSKEY_REAL_CHALLENGE` is the
 * human-confirmation guarantee, so a batch-write opt-in alone never opens the
 * write path.
 */
export function writePathPolicyFromEnv(env: NodeJS.ProcessEnv): WritePathPolicy {
  return Object.freeze({
    allowWrites: env[BATCH_WRITE_ENV] === '1' && env[REAL_CHALLENGE_ENV] === '1'
  });
}

/**
 * Create a risk-class routing executor. Reads are delegated unconditionally;
 * writes are delegated only through the policy gate and only to an injected
 * write executor. No process, browser, registry call, or argv is created here.
 */
export function createWritePathRouter(options: WritePathRouterOptions): OperationExecutor {
  return Object.freeze({
    async execute(request: ExecuteRequest): Promise<ExecuteResult> {
      if (request.riskClass === 'read-only') {
        return options.readExecutor.execute(request);
      }
      if (options.policy.allowWrites !== true) {
        return blocked(
          'WRITE-PATH POLICY: writes are disabled; both NPM_PASSKEY_BATCH_WRITE=1 and '
          + `${REAL_CHALLENGE_ENV}=1 are required`
        );
      }
      if (options.writeExecutor === undefined) {
        return blocked(
          'WRITE-PATH POLICY: no authorized write executor was supplied; the CLI never invents npm argv'
        );
      }
      return options.writeExecutor.execute(request);
    }
  });
}
