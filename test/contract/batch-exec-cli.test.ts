// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Contract tests for the opt-in batch executor CLI edge. All stores are
 * in-memory and the executor is a stand-in: no real npm process or write.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { planManifest } from '../../src/manifest.js';
import {
  createBatchRunRouteContext,
  createBatchRunWithExecutorContext
} from '../../src/scheduler-edge.js';
import { SchedulerStore } from '../../src/scheduler-store.js';
import type {
  ExecuteRequest,
  OperationExecutor,
  SchedulerClock
} from '../../src/scheduler.js';

const MANIFEST_PATH = fileURLToPath(new URL('../fixtures/batch-plan/manifest.json', import.meta.url));
const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Parameters<typeof planManifest>[0]['manifest'];
const planned = planManifest({ manifest });
if (!planned.ok) throw new Error(planned.error);
const plan = planned;
const CANDIDATE_DIGEST = `sha256:${'a'.repeat(64)}`;

function approval(): Record<string, unknown> {
  return {
    plan,
    candidateArtifactDigest: CANDIDATE_DIGEST,
    capability: {
      manifestHash: plan.manifestHash,
      operations: ['npm-version'],
      candidateArtifactDigest: CANDIDATE_DIGEST,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString()
    }
  };
}

function memoryStore(): SchedulerStore {
  return new SchedulerStore({ connection: new DatabaseSync(':memory:') });
}

const executed: ExecuteRequest[] = [];
const fakeExecutor: OperationExecutor = {
  execute: async (request): Promise<{ outcome: 'succeeded'; summary: string }> => {
    executed.push(request);
    return { outcome: 'succeeded', summary: 'contract executor' };
  }
};

const clock: SchedulerClock = {
  now: () => Date.now(),
  sleep: async (): Promise<void> => undefined
};

test('default batch run edge stays PENDING with zero writes', () => {
  const context = createBatchRunRouteContext(['batch', 'run'], {
    store: memoryStore(),
    approval: approval()
  });
  assert.ok(context.batchRunResult);
  assert.equal(context.batchRunResult.realExecution, 'PENDING');
  assert.equal(context.batchRunResult.writes, 0);
  assert.equal(context.batchRunResult.manualGate, 'PENDING');
});

test('opt-in edge drives the bounded executor and reports recorded execution', async () => {
  executed.length = 0;
  const context = await createBatchRunWithExecutorContext(['batch', 'run'], {
    store: memoryStore(),
    approval: approval(),
    executor: fakeExecutor,
    executionMode: 'recorded',
    clock
  });
  assert.ok(context.batchRunResult);
  assert.equal(context.batchRunResult.realExecution, 'recorded-process');
  assert.equal(context.batchRunResult.writes, 0);
  assert.equal(context.batchRunResult.manualGate, 'PENDING');
  assert.ok(executed.length > 0, 'the bounded executor must have been driven');
});

test('real-local mode reports local-process without implying authenticated writes', async () => {
  const context = await createBatchRunWithExecutorContext(['batch', 'run'], {
    store: memoryStore(),
    approval: approval(),
    executor: fakeExecutor,
    executionMode: 'real-local',
    clock
  });
  assert.ok(context.batchRunResult);
  assert.equal(context.batchRunResult.realExecution, 'local-process');
  assert.equal(context.batchRunResult.writes, 0);
  assert.equal(context.batchRunResult.manualGate, 'PENDING');
});

test('opt-in edge fails closed when approval is absent', async () => {
  const context = await createBatchRunWithExecutorContext(['batch', 'run'], {
    store: memoryStore(),
    executor: fakeExecutor,
    executionMode: 'recorded',
    clock
  });
  assert.equal(context.batchRunResult, undefined);
  assert.match(context.batchRunInputsError ?? '', /NEEDS USER ACTION/);
});
