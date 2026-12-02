// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  canonicalManifestHash,
  type Manifest
} from '../../src/manifest.js';
import { createBatchRunWithExecutorContext } from '../../src/scheduler-edge.js';
import { SchedulerStore } from '../../src/scheduler-store.js';
import type { ExecuteRequest, ExecuteResult, OperationExecutor } from '../../src/scheduler.js';

const CANDIDATE_DIGEST = \`sha256:\${'a'.repeat(64)}\`;
const MANIFEST: Manifest = {
  manifestVersion: 1,
  batchId: 'batch-stage-approve-test',
  registry: { url: 'https://registry.npmjs.org/', account: 'test-account' },
  packages: [{
    path: './packages/demo',
    identity: { name: 'demo-pkg', version: '1.2.3' }
  }],
  operations: [{
    id: 'approve-1',
    catalogId: 'npm-stage-approve',
    package: 'demo-pkg'
  }],
  modes: { publishMode: 'stage' },
  review: {
    requestedBy: 'tester',
    reviewedBy: 'reviewer',
    summary: 'Stage approve preflight test',
    confirmedAt: '2026-01-01T00:00:00.000Z'
  }
};

test('CLI Batch edge executes the persisted approved run with digest and manifest version', async () => {
  const store = new SchedulerStore({ connection: new DatabaseSync(':memory:') });
  const requests: ExecuteRequest[] = [];
  const executor: OperationExecutor = {
    execute: async (request): Promise<ExecuteResult> => {
      requests.push(request);
      return { outcome: 'blockedByPolicy', summary: 'hermetic test stopped before a real write' };
    }
  };
  const manifestHash = canonicalManifestHash(MANIFEST);
  const approval = {
    plan: { manifest: MANIFEST },
    candidateArtifactDigest: CANDIDATE_DIGEST,
    capability: {
      manifestHash,
      operations: ['npm-stage-approve'],
      candidateArtifactDigest: CANDIDATE_DIGEST,
      expiresAt: '2099-01-01T00:00:00.000Z'
    }
  };

  try {
    const context = await createBatchRunWithExecutorContext(['batch', 'run'], {
      store,
      runId: 'run-stage-preflight-1',
      approval,
      now: () => new Date('2026-01-01T00:00:00.000Z'),
      executor,
      executionMode: 'recorded'
    });

    const operation = store.getOperation('run-stage-preflight-1', 'approve-1');
    assert.ok(operation, 'the exact run prepared by the CLI edge must be the run executed');
    assert.equal(operation.isRepeatable, false, 'Stage approve must never be blindly repeatable');
    assert.equal(operation.expectedDigest, CANDIDATE_DIGEST, 'approved candidate digest must be durable');
    assert.equal(requests.length, 1, 'the prepared operation must execute exactly once');
    assert.equal(requests[0]?.runId, 'run-stage-preflight-1');
    assert.equal(requests[0]?.expectedDigest, CANDIDATE_DIGEST);
    assert.equal(requests[0]?.expectedVersion, '1.2.3', 'version must come from the reviewed manifest');
    assert.ok(context.batchRunResult);
    assert.equal(context.batchRunResult.runId, 'run-stage-preflight-1');
  } finally {
    store.connection.close();
  }
});
