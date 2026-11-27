// SPDX-License-Identifier: GPL-3.0-or-later
import {
  type StatusOperationSummary,
  type StatusReadModel,
  type StatusRunSummary,
  type StatusTransitionSummary,
  type VerifyGate,
  type VerifyGateRequest,
  type VerifyGateVerdict
} from '../../src/status-workflow.js';
import { TEST_SENTINELS } from './strict-keepass-cli.js';

export class SecretBoundaryError extends Error {}

/**
 * In-memory status read model fake. Records nothing remote; purely local
 * state. addRun seeds a run with a fixed updatedAt so evidence timestamps are
 * deterministic.
 */
export interface FakeRunSeed {
  runId: string;
  batchId?: string;
  manifestHash?: string;
  registryUrl?: string;
  account?: string;
  status?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface FakeOperationSeed {
  runId: string;
  operationId: string;
  catalogId: string;
  packageName?: string;
  riskClass?: string;
  state?: string;
  stateNote?: string;
  expectedDigest?: string;
  reconcileVerdict?: string;
  attempts?: number;
  updatedAt?: string;
}

export class FakeStatusReadModel implements StatusReadModel {
  public readonly runs = new Map<string, StatusRunSummary>();
  public readonly operations = new Map<string, StatusOperationSummary[]>();
  public readonly transitions = new Map<string, StatusTransitionSummary[]>();

  public addRun(seed: FakeRunSeed): StatusRunSummary {
    const run: StatusRunSummary = {
      runId: seed.runId,
      batchId: seed.batchId ?? 'batch-1',
      manifestHash: seed.manifestHash ?? 'sha256:' + 'a'.repeat(64),
      registryUrl: seed.registryUrl ?? 'https://registry.npmjs.org',
      account: seed.account ?? 'publisher',
      status: seed.status ?? 'completed',
      createdAt: seed.createdAt ?? '2026-01-01T00:00:00.000Z',
      updatedAt: seed.updatedAt ?? '2026-01-01T00:01:00.000Z'
    };
    this.runs.set(seed.runId, run);
    this.operations.set(seed.runId, []);
    return run;
  }

  public addOperation(seed: FakeOperationSeed): StatusOperationSummary {
    const operation: StatusOperationSummary = {
      runId: seed.runId,
      operationId: seed.operationId,
      catalogId: seed.catalogId,
      ...(seed.packageName === undefined ? {} : { packageName: seed.packageName }),
      riskClass: seed.riskClass ?? 'state-changing',
      state: seed.state ?? 'DISCOVERED',
      ...(seed.stateNote === undefined ? {} : { stateNote: seed.stateNote }),
      ...(seed.expectedDigest === undefined ? {} : { expectedDigest: seed.expectedDigest }),
      ...(seed.reconcileVerdict === undefined ? {} : { reconcileVerdict: seed.reconcileVerdict }),
      attempts: seed.attempts ?? 1,
      updatedAt: seed.updatedAt ?? '2026-01-01T00:02:00.000Z'
    };
    const list = this.operations.get(seed.runId);
    if (list === undefined) throw new Error(`fake read model: unknown run ${seed.runId}`);
    list.push(operation);
    return operation;
  }

  public addTransition(
    runId: string,
    operationId: string,
    transition: StatusTransitionSummary
  ): StatusTransitionSummary {
    const key = `${runId}::${operationId}`;
    const list = this.transitions.get(key) ?? [];
    list.push(transition);
    this.transitions.set(key, list);
    return transition;
  }

  public getRun(runId: string): StatusRunSummary | undefined {
    return this.runs.get(runId);
  }

  public getOperations(runId: string): readonly StatusOperationSummary[] {
    return this.operations.get(runId) ?? [];
  }

  public getTransitions(runId: string, operationId: string): readonly StatusTransitionSummary[] {
    return this.transitions.get(`${runId}::${operationId}`) ?? [];
  }
}

export interface StrictVerifyGateConfig {
  evidenceSource?: 'mock' | 'contract' | 'real';
  /** Verdict per operation id; falls back to defaultVerdict. */
  verdicts?: Readonly<Record<string, VerifyGateVerdict>>;
  defaultVerdict?: VerifyGateVerdict;
  /** Operation ids whose read-back throws (unavailable). */
  unavailable?: readonly string[];
}

export interface StrictVerifyGate {
  calls: VerifyGateRequest[];
  gate: VerifyGate;
}

/**
 * ACTIVE throwing fake: records every read-back query, throws on secret
 * sentinels reaching the boundary, and throws for configured unavailable
 * operations (read-back unavailable must stay UNKNOWN_OUTCOME, never success).
 */
export function createStrictVerifyGate(config: StrictVerifyGateConfig = {}): StrictVerifyGate {
  const calls: VerifyGateRequest[] = [];

  const gate: VerifyGate = {
    evidenceSource: config.evidenceSource ?? 'mock',
    reconcile(request: VerifyGateRequest): VerifyGateVerdict {
      calls.push(request);
      const serialized = JSON.stringify(request);
      for (const sentinel of Object.values(TEST_SENTINELS)) {
        if (serialized.includes(sentinel)) {
          throw new SecretBoundaryError(`secret sentinel reached verify gate boundary: ${sentinel}`);
        }
      }
      if (config.unavailable?.includes(request.operationId)) {
        throw new Error('verify gate read-back unavailable');
      }
      return config.verdicts?.[request.operationId] ?? config.defaultVerdict ?? { applied: true, digestMatch: true };
    }
  };

  return { calls, gate };
}

/** Deterministic status/verify workflow clock. */
export class FakeStatusClock {
  private currentMs: number;

  public constructor(startMs = 1_760_000_000_000) {
    this.currentMs = startMs;
  }

  public now(): Date {
    const date = new Date(this.currentMs);
    this.currentMs += 1000;
    return date;
  }
}
