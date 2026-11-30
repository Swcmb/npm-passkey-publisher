// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Contract tests for the Batch read-only Registry reconciliation wiring.
 *
 * All stores are in-memory and the read-back boundary is a recorded stand-in:
 * no real npm process, network, or Registry write is reachable. These tests pin
 * the four reconciliation outcomes and prove the public resume edge never opens
 * a write boundary while reconciling an UNKNOWN_OUTCOME.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { routeCommand } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { planManifest } from '../../src/manifest.js';
import {
  createBatchRunWithExecutorContext,
  createResumeRouteContext
} from '../../src/scheduler-edge.js';
import { SchedulerStore } from '../../src/scheduler-store.js';
import { createRecordedRegistryBoundary } from '../../src/registry-read-boundary.js';
import type { ExecuteRequest, OperationExecutor, SchedulerClock } from '../../src/scheduler.js';

const MANIFEST_PATH = fileURLToPath(new URL('../fixtures/batch-plan/manifest.json', import.meta.url));
const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Parameters<typeof planManifest>[0]['manifest'];
const plan = (() => {
  const result = planManifest({ manifest });
  if (!result.ok) throw new Error(result.error);
  return result;
})();
const CANDIDATE_DIGEST = `sha256:${'a'.repeat(64)}`;
const SRI_OK = `sha512-${Buffer.from('a'.repeat(64)).toString('base64')}`;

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

const clock: SchedulerClock = { now: () => Date.now(), sleep: async (): Promise<void> => undefined };

function traps(calls: string[]): {
  spawn: (...args: unknown[]) => never;
  registry: { publish: (...args: unknown[]) => never; write: (...args: unknown[]) => never };
} {
  const record = (name: string): never => {
    calls.push(name);
    throw new Error(`${name} reached a write boundary`);
  };
  return {
    spawn: (): never => record('spawn'),
    registry: { publish: (): never => record('registry.publish'), write: (): never => record('registry.write') }
  };
}

/** Seed a run whose two read-only operations are both stuck in UNKNOWN_OUTCOME. */
function seedUnknownReadOnly(store: SchedulerStore, runId: string, operationIds: readonly string[]): void {
  store.createRun({
    runId,
    batchId: 'batch-reconcile-contract',
    manifestHash: plan.manifestHash,
    registryUrl: 'https://registry.npmjs.org/',
    account: 'contract-publisher'
  });
  for (const operationId of operationIds) {
    store.appendOperation({
      runId,
      operationId,
      catalogId: 'npm-view-version',
      packageName: '@scope/pkg',
      riskClass: 'read-only',
      dependsOn: [],
      isRepeatable: true,
      executable: true
    });
    for (const state of ['PREFLIGHT_OK', 'AUTH_PENDING', 'AUTHENTICATED', 'EXECUTING'] as const) {
      store.transitionOperation(runId, operationId, state);
    }
    store.transitionOperation(runId, operationId, 'UNKNOWN_OUTCOME');
  }
}

test('resume maps applied-verified to SUCCEEDED without re-executing, using the injected read-only boundary', () => {
  const store = memoryStore();
  const calls: string[] = [];
  seedUnknownReadOnly(store, 'run-verified', ['op-1']);
  const boundary = createRecordedRegistryBoundary({
    verdicts: { 'op-1': { applied: true, digestMatch: true, observedDigest: SRI_OK } }
  });
  const result = routeCommand(
    ['resume', 'run-verified'],
    createResumeRouteContext(['resume', 'run-verified'], { store, calls, reconcile: boundary.reconcile, ...traps(calls) })
  );
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /verdict=applied-verified/);
  assert.match(result.stdout, /state=SUCCEEDED/);
  assert.match(result.stdout, /no blind retry/);
  assert.equal(store.getOperation('run-verified', 'op-1')?.state, 'SUCCEEDED');
  assert.deepEqual(calls, [], 'reconciliation must never touch a write boundary');
  assert.equal(boundary.calls.length, 1, 'the read-only boundary was consulted exactly once');
});

test('resume maps a digest mismatch to POSTCONDITION_MISMATCH and quarantines the run', () => {
  const store = memoryStore();
  const calls: string[] = [];
  seedUnknownReadOnly(store, 'run-mismatch', ['op-1']);
  const boundary = createRecordedRegistryBoundary({
    verdicts: { 'op-1': { applied: true, digestMatch: false, observedDigest: `sha512-${'b'.repeat(64)}` } }
  });
  const result = routeCommand(
    ['resume', 'run-mismatch'],
    createResumeRouteContext(['resume', 'run-mismatch'], { store, calls, reconcile: boundary.reconcile, ...traps(calls) })
  );
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /verdict=applied-digest-mismatch/);
  assert.match(result.stdout, /state=POSTCONDITION_MISMATCH/);
  assert.equal(store.getOperation('run-mismatch', 'op-1')?.state, 'POSTCONDITION_MISMATCH');
  assert.equal(store.getRun('run-mismatch')?.status, 'quarantined');
  assert.deepEqual(calls, []);
});

test('resume keeps UNKNOWN_OUTCOME and requires confirmation on not-applied, with no blind retry', () => {
  const store = memoryStore();
  const calls: string[] = [];
  seedUnknownReadOnly(store, 'run-not-applied', ['op-1']);
  const attemptsBefore = store.getOperation('run-not-applied', 'op-1')?.attempts;
  const boundary = createRecordedRegistryBoundary({ verdicts: { 'op-1': { applied: false } } });
  const result = routeCommand(
    ['resume', 'run-not-applied'],
    createResumeRouteContext(['resume', 'run-not-applied'], { store, calls, reconcile: boundary.reconcile, ...traps(calls) })
  );
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /verdict=not-applied/);
  assert.match(result.stdout, /state=UNKNOWN_OUTCOME/);
  assert.match(result.stdout, /requiresConfirmation=true/);
  assert.equal(store.getOperation('run-not-applied', 'op-1')?.state, 'UNKNOWN_OUTCOME');
  assert.equal(store.getOperation('run-not-applied', 'op-1')?.attempts, attemptsBefore);
  assert.deepEqual(calls, []);
});

test('resume reports registry-unavailable when the read-only boundary throws, still without a retry', () => {
  const store = memoryStore();
  const calls: string[] = [];
  seedUnknownReadOnly(store, 'run-unavailable', ['op-1']);
  const boundary = createRecordedRegistryBoundary({ unavailable: ['op-1'] });
  const result = routeCommand(
    ['resume', 'run-unavailable'],
    createResumeRouteContext(['resume', 'run-unavailable'], { store, calls, reconcile: boundary.reconcile, ...traps(calls) })
  );
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /verdict=registry-unavailable/);
  assert.match(result.stdout, /state=UNKNOWN_OUTCOME/);
  assert.equal(store.getOperation('run-unavailable', 'op-1')?.state, 'UNKNOWN_OUTCOME');
  assert.deepEqual(calls, []);
});

test('the opt-in executor edge accepts an injected reconcile boundary and still runs only read-only shapes', async () => {
  const store = memoryStore();
  const executed: ExecuteRequest[] = [];
  const executor: OperationExecutor = {
    execute: async (request): Promise<{ outcome: 'succeeded'; summary: string }> => {
      executed.push(request);
      return { outcome: 'succeeded', summary: 'recorded' };
    }
  };
  const boundary = createRecordedRegistryBoundary({});
  const context = await createBatchRunWithExecutorContext(['batch', 'run'], {
    store,
    approval: approval(),
    executor,
    executionMode: 'recorded',
    clock,
    reconcile: boundary.reconcile
  });
  assert.ok(context.batchRunResult);
  assert.equal(context.batchRunResult.writes, 0);
  assert.equal(context.batchRunResult.manualGate, 'PENDING');
  assert.ok(executed.length > 0, 'the bounded read-only executor was driven');
  // A clean read-only run never needs reconciliation.
  assert.equal(boundary.calls.length, 0);
});

test('cli.ts wires the read-only reconciliation gate only behind its explicit opt-in', () => {
  const source = readFileSync(fileURLToPath(new URL('../../src/cli.ts', import.meta.url)), 'utf8');
  assert.match(source, /NPM_PASSKEY_BATCH_RECONCILE/);
  assert.match(source, /createReadOnlyRegistryBoundary/);
  // The gate must guard the resume route, not run unconditionally.
  assert.match(source, /BATCH_RECONCILE_ENV\] !== '1'\) return createResumeRouteContext\(args\)/);
});
