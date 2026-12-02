// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Human-gated write OperationExecutor for the batch scheduler.
 *
 * This is a PROGRAMMATIC SEAM, not a public-CLI default. It deliberately does
 * not change the catalog, manifest schema, or any public command route: the
 * default public CLI keeps `writes=0` / `manualGate=PENDING`, catalog write
 * shapes stay unsupported, and the human passkey confirmation stays in the
 * loop. Unattended/automated passkey confirmation is a project red line and is
 * NOT implemented here (UIA stays frozen; `weakensHumanConfirmation` is never
 * produced).
 *
 * Every write goes through {@link runRealChallenge}, the same streaming-PTY +
 * system-browser boundary as `auth challenge -- <npm args...>`: npm emits its
 * web OTP authUrl, a system Edge/Chrome is opened, and a HUMAN confirms the
 * passkey in KeePassXC. This module never fabricates an assertion, captures a
 * token, reimplements npm's doneUrl polling, or mutates npm config.
 *
 * Fail-closed design:
 * - no `allowWrites` opt-in or no injected argv provider -> blockedByPolicy;
 * - challenge gate closed (`NPM_PASSKEY_REAL_CHALLENGE !== 1`) -> blockedByPolicy;
 * - secret-bearing / malformed argv -> blockedByPolicy (fully redacted);
 * - a write that may have started but whose outcome is unresolved -> `unknown`,
 *   which the scheduler maps to UNKNOWN_OUTCOME and P0 reconciliation resolves
 *   before any retry (never an automatic replay).
 */
import { runRealChallenge, type ChallengeRunOptions } from './real-challenge.js';
import { containsSecret, redact } from './redact.js';
import type {
  ExecuteRequest,
  ExecuteResult,
  OperationExecutor
} from './scheduler.js';

/** argv is always prefixed with an implicit `npm`; no shell, no flags injection. */
export type WriteArgv = readonly string[];

export interface WriteArgvRequest {
  readonly runId: string;
  readonly operationId: string;
  readonly catalogId: string;
  readonly packageName?: string;
  readonly attempt: number;
  /** Digest and version bound by the approved Batch manifest/capability. */
  readonly expectedDigest?: string;
  readonly expectedVersion?: string;
}

/**
 * Supplies the exact, already-approved npm argv for a write operation.
 * Injected by an authorized caller; this module never invents argv from a
 * catalog shape or manifest field. Returning undefined blocks the operation.
 */
export type WriteArgvProvider = (request: WriteArgvRequest) => WriteArgv | undefined;

/** Structured refusal from a pre-write check; the detail is redacted upstream. */
export type PreWriteCheck = (
  request: WriteArgvRequest,
  argv: readonly string[]
) => { readonly ok: true } | { readonly ok: false; readonly detail: string };

export interface HumanGatedExecutorOptions {
  /** Explicit opt-in; default false keeps every write unreachable. */
  readonly allowWrites?: boolean;
  /**
   * The argv provider from the authorized caller. Absent -> every write is
   * blocked. It must return a non-empty, secret-free argv or undefined.
   */
  readonly argvProvider?: WriteArgvProvider;
  /**
   * Last check before the passkey ceremony. It receives the exact argv that is
   * about to run, so a caller can re-verify the staged facts and the candidate
   * artifact against what was approved. A refusal means the ceremony never
   * starts and no process is spawned.
   */
  readonly preWriteCheck?: PreWriteCheck;
  /** Challenge-run options; `enabled` must be true for a write to execute. */
  readonly challenge?: ChallengeRunOptions;
  /**
   * Injectable challenge runner (defaults to runRealChallenge). Tests inject a
   * hermetic stub; production uses the real streaming-PTY + browser boundary.
   */
  readonly runChallenge?: typeof runRealChallenge;
}

function blocked(summary: string): ExecuteResult {
  return Object.freeze({ outcome: 'blockedByPolicy' as const, summary: redact(summary) });
}

function validateArgv(argv: WriteArgv | undefined): string[] | undefined {
  if (argv === undefined || argv.length === 0) return undefined;
  if (argv.some((arg) => typeof arg !== 'string' || arg.length === 0 || arg.includes('\n') || containsSecret(arg))) {
    return undefined;
  }
  return [...argv];
}

/**
 * Create a human-gated write executor. Read-only operations are never sent to
 * this executor by the scheduler's catalog (they use the catalog executor), so
 * this instance only needs to handle write-shaped requests; any request whose
 * argv cannot be authorized is blocked, never executed.
 */
export function createHumanGatedExecutor(options: HumanGatedExecutorOptions): OperationExecutor {
  const runner = options.runChallenge ?? runRealChallenge;
  return Object.freeze({
    async execute(request: ExecuteRequest): Promise<ExecuteResult> {
      if (options.allowWrites !== true) {
        return blocked('HUMAN-GATED EXECUTOR: write operations require an explicit allowWrites opt-in');
      }
      const argv = validateArgv(options.argvProvider?.({
        runId: request.runId,
        operationId: request.operationId,
        catalogId: request.catalogId,
        ...(request.packageName === undefined ? {} : { packageName: request.packageName }),
        attempt: request.attempt,
        ...(request.expectedDigest === undefined ? {} : { expectedDigest: request.expectedDigest }),
        ...(request.expectedVersion === undefined ? {} : { expectedVersion: request.expectedVersion })
      }));
      if (argv === undefined) {
        return blocked('HUMAN-GATED EXECUTOR: no valid approved argv for this operation');
      }
      const challenge: ChallengeRunOptions = options.challenge ?? { enabled: false };
      if (challenge.enabled !== true) {
        return blocked('HUMAN-GATED EXECUTOR: real challenge gate is closed; a human passkey confirmation is required');
      }
      if (options.preWriteCheck === undefined) {
        return blocked('HUMAN-GATED EXECUTOR: Stage preflight probe is unavailable; no write may proceed');
      }
      const verdict = options.preWriteCheck(
        {
          runId: request.runId,
          operationId: request.operationId,
          catalogId: request.catalogId,
          ...(request.packageName === undefined ? {} : { packageName: request.packageName }),
          attempt: request.attempt,
          ...(request.expectedDigest === undefined ? {} : { expectedDigest: request.expectedDigest }),
          ...(request.expectedVersion === undefined ? {} : { expectedVersion: request.expectedVersion })
        },
        argv
      );
      if (verdict.ok !== true) {
        return blocked(`HUMAN-GATED EXECUTOR: pre-write check refused: ${verdict.detail}`);
      }

      let result;
      try {
        result = await runner(argv, challenge);
      } catch (error) {
        // A write may have started; leave the outcome unresolved for reconciliation.
        return Object.freeze({
          outcome: 'unknown' as const,
          summary: redact(`HUMAN-GATED EXECUTOR: challenge runner failed: ${error instanceof Error ? error.message : String(error)}`)
        });
      }

      switch (result.state) {
        case 'COMPLETED':
          return Object.freeze({
            outcome: 'succeeded' as const,
            summary: redact(`human-confirmed npm command completed (exit ${result.npmExitCode ?? 0})`)
          });
        case 'NO_CHALLENGE_REQUIRED':
          // The command did not need 2FA but still exited 0; it is a real write
          // only if the argv was authorized. Outcome is genuine success.
          return Object.freeze({
            outcome: 'succeeded' as const,
            summary: redact('npm completed without a 2FA challenge')
          });
        case 'NOT_ATTEMPTED':
        case 'UNAVAILABLE':
          return blocked(`HUMAN-GATED EXECUTOR: challenge not run (${result.state})`);
        case 'BROWSER_DISPATCHED':
        case 'FAILED':
        default:
          // Browser dispatch happened or npm exited non-zero after a possible
          // write: the real outcome is unresolved until Registry reconciliation.
          return Object.freeze({
            outcome: 'unknown' as const,
            summary: redact(`HUMAN-GATED EXECUTOR: unresolved write outcome (${result.state})`)
          });
      }
    }
  });
}
