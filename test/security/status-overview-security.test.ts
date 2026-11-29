// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { routeCommand } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { createStatusOverviewInputs } from '../../src/status-edge.js';
import { runStatusOverview } from '../../src/status-workflow.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';
import {
  createStrictVerifyGate,
  FakeStatusClock,
  FakeStatusReadModel
} from '../fakes/strict-status-boundaries.js';

function trappingBoundaries(): {
  spawn: () => never;
  registry: { publish: () => never; write: () => never };
  configWrite: () => never;
} {
  const fail = (name: string): never => {
    throw new Error(`forbidden side effect reached: ${name}`);
  };
  return {
    spawn: () => fail('spawn'),
    registry: { publish: () => fail('registry.publish'), write: () => fail('registry.write') },
    configWrite: () => fail('configWrite')
  };
}

function seededModel(): FakeStatusReadModel {
  const model = new FakeStatusReadModel();
  model.addRun({ runId: 'run-1', batchId: 'batch-1', status: 'completed' });
  model.addOperation({
    runId: 'run-1',
    operationId: 'op-publish',
    catalogId: 'publish direct',
    riskClass: 'state-changing',
    state: 'SUCCEEDED',
    expectedDigest: 'sha256:' + 'b'.repeat(64)
  });
  Object.assign(model, {
    listRunIds: () => [...model.runs.keys()],
    listAccountReferences: () => [],
    listTrustConfigs: () => []
  });
  return model;
}

function assertNoSentinels(text: string): void {
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    assert.ok(!text.includes(sentinel), `${label} leaked into output`);
  }
}

test('status overview redacts secret sentinels from every injected local section', () => {
  const model = new FakeStatusReadModel();
  model.addRun({
    runId: 'run-1',
    batchId: 'batch-1',
    account: `publisher/${TEST_SENTINELS.openai}`,
    status: 'completed'
  });
  Object.assign(model, {
    listRunIds: () => [...model.runs.keys()],
    listAccountReferences: () => [],
    listTrustConfigs: () => [{
      packageName: `@scope/${TEST_SENTINELS.github}`,
      repository: 'acme/repo',
      lastAppliedAt: '2026-01-01T00:02:00.000Z',
      lastRunId: 'run-1'
    }]
  });
  const result = runStatusOverview({
    readModel: model,
    config: {
      state: 'AVAILABLE',
      registryUrl: 'https://registry.npmjs.org',
      evidenceSource: 'local',
      at: '2026-02-01T00:00:00.000Z'
    },
    credentials: [{
      name: 'npmLogin',
      state: 'NEEDS_USER_ACTION',
      evidence: 'candidate',
      detail: `probe ${TEST_SENTINELS.jwt} not verified`,
      at: '2026-02-01T00:00:00.000Z'
    }],
    clock: new FakeStatusClock()
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assertNoSentinels(result.output);
  assertNoSentinels(JSON.stringify(result.report));
  assert.match(result.output, /\[REDACTED\]/);
});

test('status overview edge rejects a secret-bearing config before any read or write boundary', () => {
  const configText = JSON.stringify({
    schemaVersion: 1,
    registryUrl: 'https://registry.npmjs.org',
    keepassCliPath: 'C:/tools/keepassxc-cli.exe',
    databasePath: 'C:/vault/passwords.kdbx',
    entryReference: 'npm/publisher',
    browserEngine: 'chromium',
    profilePolicy: 'managed',
    providerPreference: 'passkey',
    publishMode: 'stage',
    trustPermission: 'stage-only',
    writeConcurrency: 1,
    token: TEST_SENTINELS.openai
  });
  const inputs = createStatusOverviewInputs({ configText, at: '2026-02-01T00:00:00.000Z' });
  assert.equal(inputs.config.state, 'REJECTED');
  assert.equal(inputs.config.exitCode, EXIT_CODES.policyBlock);
  assert.ok(inputs.config.detail !== undefined);
  assert.match(inputs.config.detail, /\[REDACTED\]/);
  assertNoSentinels(JSON.stringify(inputs));

  const traps = trappingBoundaries();
  const result = routeCommand(['status'], {
    statusBackend: seededModel(),
    statusOverview: inputs,
    spawn: traps.spawn,
    registry: traps.registry,
    configWrite: traps.configWrite
  });
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assertNoSentinels(result.stdout + result.stderr);
  assert.match(result.stdout, /config state=REJECTED/);
});

test('verify --batch with a secret-bearing id fails closed at the redaction boundary', () => {
  const traps = trappingBoundaries();
  const result = routeCommand(['verify', '--batch', TEST_SENTINELS.openai], {
    statusBackend: seededModel(),
    spawn: traps.spawn,
    registry: traps.registry,
    configWrite: traps.configWrite
  });
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.equal(result.stdout, '');
  assertNoSentinels(result.stdout + result.stderr);
  assert.match(result.stderr, /\[REDACTED\]/);
});

test('verify --batch with unavailable read-back stays UNKNOWN_OUTCOME exit 4 and is never stubbed', () => {
  const { gate, calls } = createStrictVerifyGate({
    evidenceSource: 'contract',
    unavailable: ['op-publish']
  });
  const traps = trappingBoundaries();
  const result = routeCommand(['verify', '--batch', 'run-1'], {
    statusBackend: seededModel(),
    verifyGate: gate,
    spawn: traps.spawn,
    registry: traps.registry,
    configWrite: traps.configWrite
  });
  assert.equal(calls.length, 1);
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /overall=UNKNOWN_OUTCOME/);
  assert.match(result.stdout, /gateEvidenceSource=contract/);
  assert.match(result.stdout, /realGate=pending/);
  assert.match(result.stdout, /check op-publish check=UNKNOWN_OUTCOME/);
  assert.doesNotMatch(result.stdout, /overall=VERIFIED/);
});

test('verify --batch labels approved-fallback vs gate-observed evidence truthfully', () => {
  const withoutDigest = createStrictVerifyGate({ evidenceSource: 'real' });
  const fallback = routeCommand(['verify', '--batch', 'run-1'], {
    statusBackend: seededModel(),
    verifyGate: withoutDigest.gate
  });
  assert.equal(fallback.exitCode, EXIT_CODES.success);
  assert.match(fallback.stdout, /gateEvidenceSource=real/);
  assert.match(fallback.stdout, /observedDigestSource=approved-fallback/);
  assert.match(fallback.stdout, /without returning an observed digest/);

  const withDigest = createStrictVerifyGate({
    evidenceSource: 'real',
    verdicts: {
      'op-publish': {
        applied: true,
        digestMatch: true,
        observedDigest: 'sha256:' + 'b'.repeat(64)
      }
    }
  });
  const observed = routeCommand(['verify', '--batch', 'run-1'], {
    statusBackend: seededModel(),
    verifyGate: withDigest.gate
  });
  assert.equal(observed.exitCode, EXIT_CODES.success);
  assert.match(observed.stdout, /overall=VERIFIED/);
  assert.match(observed.stdout, /observedDigestSource=gate-observed/);
  assert.match(observed.stdout, /realGate=observed/);
});
