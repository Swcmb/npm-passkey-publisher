// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  COMMANDS,
  renderHelp,
  routeCommand,
  type RouteContext
} from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { planManifest } from '../../src/manifest.js';
import type { RegistryReconcileQuery } from '../../src/scheduler.js';
import {
  createBatchRunRouteContext,
  createCancelRouteContext,
  createResumeRouteContext
} from '../../src/scheduler-edge.js';
import { SchedulerStore } from '../../src/scheduler-store.js';

const MANIFEST_PATH = fileURLToPath(new URL('../fixtures/batch-plan/manifest.json', import.meta.url));
const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Parameters<typeof planManifest>[0]['manifest'];
const plan = (() => {
  const result = planManifest({ manifest });
  if (!result.ok) throw new Error(result.error);
  return result;
})();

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
    registry: {
      publish: (): never => record('registry.publish'),
      write: (): never => record('registry.write')
    }
  };
}

function render(context: RouteContext | undefined, args: string[]): ReturnType<typeof routeCommand> {
  return routeCommand(args, context);
}

function seedUnknownOperations(store: SchedulerStore, runId: string): void {
  store.createRun({
    runId,
    batchId: 'batch-resume-contract',
    manifestHash: plan.manifestHash,
    registryUrl: 'https://registry.npmjs.org/',
    account: 'contract-publisher'
  });
  for (const [operationId, repeatable] of [['op-verified', true], ['op-ambiguous', false]] as const) {
    store.appendOperation({
      runId,
      operationId,
      catalogId: repeatable ? 'npm-version' : 'npm-publish',
      riskClass: repeatable ? 'read-only' : 'destructive',
      dependsOn: [],
      isRepeatable: repeatable,
      executable: true
    });
    for (const state of ['PREFLIGHT_OK', 'AUTH_PENDING', 'AUTHENTICATED', 'EXECUTING'] as const) {
      store.transitionOperation(runId, operationId, state);
    }
    store.transitionOperation(runId, operationId, 'UNKNOWN_OUTCOME');
  }
}

test('batch run prepares a durable local record with stable runId and zero write-boundary calls', () => {
  const store = memoryStore();
  const calls: string[] = [];
  const context = createBatchRunRouteContext(['batch', 'run'], {
    store,
    approval: approval(),
    runId: 'run-contract-stable',
    calls,
    ...traps(calls)
  });
  const result = render(context, ['batch', 'run']);

  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /runId=run-contract-stable/);
  assert.match(result.stdout, /manifestHash=sha256:[0-9a-f]{64}/);
  assert.match(result.stdout, /durableStatus=prepared/);
  assert.match(result.stdout, /realExecution=PENDING/);
  assert.match(result.stdout, /writes=0/);
  assert.match(result.stdout, /manualGate=PENDING/);
  assert.equal(result.stderr, '');

  const run = store.getRun('run-contract-stable');
  assert.ok(run);
  assert.equal(run.batchId, manifest.batchId);
  assert.equal(run.manifestHash, plan.manifestHash);
  assert.equal(run.status, 'prepared');
  assert.deepEqual(
    store.getOperations(run.runId).map((operation) => operation.operationId).sort(),
    ['op-publish', 'op-version']
  );
  assert.deepEqual(calls, []);
});

test('batch run refuses missing and invalid approvals before touching the durable store', () => {
  const missingStore = memoryStore();
  const missingCalls: string[] = [];
  const missing = render(
    createBatchRunRouteContext(['batch', 'run'], { store: missingStore, calls: missingCalls, ...traps(missingCalls) }),
    ['batch', 'run']
  );
  assert.equal(missing.exitCode, EXIT_CODES.userActionRequired);
  assert.match(missing.stderr, /BATCH RUN.*NEEDS USER ACTION|APPROVAL BLOCKED/);
  assert.equal(missing.stdout, '');
  assert.deepEqual(missingStore.listRunIds(), []);
  assert.deepEqual(missingCalls, []);

  const invalidApproval = approval() as { capability: { expiresAt: string } };
  invalidApproval.capability.expiresAt = '2000-01-01T00:00:00.000Z';
  const invalidStore = memoryStore();
  const invalidCalls: string[] = [];
  const invalid = render(
    createBatchRunRouteContext(['batch', 'run'], {
      store: invalidStore,
      approval: invalidApproval,
      calls: invalidCalls,
      ...traps(invalidCalls)
    }),
    ['batch', 'run']
  );
  assert.equal(invalid.exitCode, EXIT_CODES.policyBlock);
  assert.match(invalid.stderr, /APPROVAL BLOCKED/);
  assert.equal(invalid.stdout, '');
  assert.deepEqual(invalidStore.listRunIds(), []);
  assert.deepEqual(invalidCalls, []);
});

test('an invalid approval leaves a fresh state file completely untouched', () => {
  const directory = mkdtempSync(join(tmpdir(), 'npm-passkey-c8-no-write-'));
  const statePath = join(directory, 'fresh.db');
  try {
    writeFileSync(statePath, '');
    const invalid = approval() as { capability: { manifestHash: string } };
    invalid.capability.manifestHash = 'sha256:mismatch';
    const result = render(
      createBatchRunRouteContext(['batch', 'run'], {
        env: { NPM_PASSKEY_STATE_FILE: statePath },
        approval: invalid
      }),
      ['batch', 'run']
    );
    assert.equal(result.exitCode, EXIT_CODES.policyBlock);
    const connection = new DatabaseSync(statePath, { readOnly: true });
    try {
      const row = connection.prepare("SELECT count(*) AS count FROM sqlite_master WHERE type = 'table'").get() as { count: number };
      assert.equal(row.count, 0);
    } finally {
      connection.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('resume reconciles before any retry, reports unavailable verdicts and non-repeatable operations', () => {
  const store = memoryStore();
  const calls: string[] = [];
  seedUnknownOperations(store, 'run-resume-contract');
  const attemptsBefore = store.getOperation('run-resume-contract', 'op-ambiguous')?.attempts;
  const context = createResumeRouteContext(['resume', 'run-resume-contract'], {
    store,
    calls,
    reconcile: (query: RegistryReconcileQuery) => {
      if (query.operationId === 'op-ambiguous') throw new Error('registry offline');
      return { applied: true, digestMatch: true, observedDigest: CANDIDATE_DIGEST };
    },
    ...traps(calls)
  });
  const result = render(context, ['resume', 'run-resume-contract']);

  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /runId=run-resume-contract/);
  assert.match(result.stdout, /verdict=applied-verified/);
  assert.match(result.stdout, /verdict=registry-unavailable/);
  assert.match(result.stdout, /nonRepeatableOperations:.*op-ambiguous/);
  assert.match(result.stdout, /no blind retry/);
  assert.equal(result.stderr, '');
  assert.equal(store.getOperation('run-resume-contract', 'op-ambiguous')?.state, 'UNKNOWN_OUTCOME');
  assert.equal(store.getOperation('run-resume-contract', 'op-ambiguous')?.attempts, attemptsBefore);
  assert.equal(store.getOperation('run-resume-contract', 'op-verified')?.state, 'SUCCEEDED');
  assert.deepEqual(calls, []);
});

test('cancel skips queued writes and explicitly claims no rollback', () => {
  const store = memoryStore();
  const calls: string[] = [];
  store.createRun({
    runId: 'run-cancel-contract',
    batchId: 'batch-cancel-contract',
    manifestHash: plan.manifestHash,
    registryUrl: 'https://registry.npmjs.org/',
    account: 'contract-publisher'
  });
  for (const operationId of ['op-version', 'op-publish']) {
    store.appendOperation({
      runId: 'run-cancel-contract',
      operationId,
      catalogId: operationId === 'op-version' ? 'npm-version' : 'npm-publish',
      riskClass: operationId === 'op-version' ? 'read-only' : 'destructive',
      dependsOn: [],
      isRepeatable: operationId === 'op-version',
      executable: true
    });
  }
  const result = render(
    createCancelRouteContext(['cancel', 'run-cancel-contract'], { store, calls, ...traps(calls) }),
    ['cancel', 'run-cancel-contract']
  );

  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /runStatus=cancelled/);
  assert.match(result.stdout, /skippedOperations=(?:op-version,op-publish|op-publish,op-version)/);
  assert.match(result.stdout, /no rollback claimed/);
  assert.equal(result.stderr, '');
  assert.equal(store.getRun('run-cancel-contract')?.status, 'cancelled');
  assert.deepEqual(store.getOperations('run-cancel-contract').map((operation) => operation.state), ['SKIPPED', 'SKIPPED']);
  assert.deepEqual(store.getOperations('run-cancel-contract').map((operation) => operation.operationId).sort(), ['op-publish', 'op-version']);
  assert.deepEqual(calls, []);
});

test('all three scheduler routes fail closed with exit 2 and no database creation when the state file is absent', () => {
  const directory = mkdtempSync(join(tmpdir(), 'npm-passkey-c8-contract-'));
  const missingPath = join(directory, 'absent.db');
  try {
    for (const args of [['batch', 'run'], ['resume', 'run-1'], ['cancel', 'run-1']]) {
      const env = { NPM_PASSKEY_STATE_FILE: missingPath } as NodeJS.ProcessEnv;
      const context = args[0] === 'batch'
        ? createBatchRunRouteContext(args, { env, approval: approval() })
        : args[0] === 'resume'
          ? createResumeRouteContext(args, { env })
          : createCancelRouteContext(args, { env });
      const result = render(context, args);
      assert.equal(result.exitCode, EXIT_CODES.usageError, JSON.stringify(args));
      assert.match(result.stderr, /USAGE ERROR/);
      assert.equal(result.stdout, '');
    }
    assert.equal(existsSync(missingPath), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('help advertises all three scheduler commands as available', () => {
  for (const name of ['batch run', 'resume <id>', 'cancel <id>']) {
    const command = COMMANDS.find((candidate) => candidate.name === name);
    assert.ok(command, `missing registry entry ${name}`);
    assert.equal(command.status, 'available');
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(renderHelp(), new RegExp(`^- ${escaped} \\[available\\]$`, 'm'));
  }
});
