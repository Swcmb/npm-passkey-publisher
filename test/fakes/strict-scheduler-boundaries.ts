// SPDX-License-Identifier: GPL-3.0-or-later
import { RegistryUnavailableError } from '../../src/scheduler.js';
import {
  type ExecuteRequest,
  type ExecuteResult,
  type OperationExecutor,
  type RegistryReconcileQuery,
  type RegistryReconcileVerdict,
  type RegistryReadBoundary,
  type SchedulerClock
} from '../../src/scheduler.js';
import { TEST_SENTINELS } from './strict-keepass-cli.js';

export class SecretBoundaryError extends Error {}

/** Injected clock: fully deterministic, never sleeps for real. */
export class FakeClock implements SchedulerClock {
  private currentMs: number;

  public readonly sleeps: number[] = [];

  public constructor(startMs = 1_760_000_000_000) {
    this.currentMs = startMs;
  }

  public now(): number {
    return this.currentMs;
  }

  public async sleep(ms: number): Promise<void> {
    this.sleeps.push(ms);
    this.currentMs += ms;
  }

  public advance(ms: number): void {
    this.currentMs += ms;
  }
}

export interface StrictExecutorConfig {
  /** Outcome per operation id; falls back to defaultOutcome. */
  outcomes?: Readonly<Record<string, ExecuteResult>>;
  defaultOutcome?: ExecuteResult;
  /** Full-control hook: returns the result (or a pending promise) for a request. */
  respond?: (request: ExecuteRequest) => Promise<ExecuteResult> | ExecuteResult;
  /** Simulate a killed process / unexpected executor crash after recording the call. */
  crashOn?: Readonly<Record<string, Error>>;
}

export interface RecordedExecution {
  request: ExecuteRequest;
  index: number;
}

export interface StrictOperationExecutor {
  calls: RecordedExecution[];
  executor: OperationExecutor;
}

export function createStrictOperationExecutor(config: StrictExecutorConfig = {}): StrictOperationExecutor {
  const calls: RecordedExecution[] = [];

  const executor: OperationExecutor = {
    async execute(request: ExecuteRequest): Promise<ExecuteResult> {
      const index = calls.length;
      calls.push({ request, index });
      const serialized = JSON.stringify(request);
      for (const sentinel of Object.values(TEST_SENTINELS)) {
        if (serialized.includes(sentinel)) {
          throw new SecretBoundaryError(`secret sentinel reached executor boundary: ${sentinel}`);
        }
      }
      const crash = config.crashOn?.[request.operationId];
      if (crash) throw crash;
      const custom = config.respond?.(request);
      if (custom !== undefined) return await custom;
      return config.outcomes?.[request.operationId] ?? config.defaultOutcome ?? { outcome: 'succeeded' };
    }
  };

  return { calls, executor };
}

export interface StrictRegistryConfig {
  /** Verdict per operation id; falls back to defaultVerdict. */
  verdicts?: Readonly<Record<string, RegistryReconcileVerdict>>;
  defaultVerdict?: RegistryReconcileVerdict;
  /** Operation ids whose read-back throws RegistryUnavailableError. */
  unavailable?: readonly string[];
}

export interface StrictRegistryBoundary {
  calls: RegistryReconcileQuery[];
  boundary: RegistryReadBoundary;
}

export function createStrictRegistryBoundary(config: StrictRegistryConfig = {}): StrictRegistryBoundary {
  const calls: RegistryReconcileQuery[] = [];

  const boundary: RegistryReadBoundary = {
    reconcile(query: RegistryReconcileQuery): RegistryReconcileVerdict {
      calls.push(query);
      const serialized = JSON.stringify(query);
      for (const sentinel of Object.values(TEST_SENTINELS)) {
        if (serialized.includes(sentinel)) {
          throw new SecretBoundaryError(`secret sentinel reached registry boundary: ${sentinel}`);
        }
      }
      if (config.unavailable?.includes(query.operationId)) {
        throw new RegistryUnavailableError('registry read-back unavailable');
      }
      return config.verdicts?.[query.operationId] ?? config.defaultVerdict ?? { applied: false };
    }
  };

  return { calls, boundary };
}
