// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { routeCommand } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { createLocalDoctorInputs } from '../../src/doctor-edge.js';
import { createStatusOverviewInputs } from '../../src/status-edge.js';
import {
  runStatusOverview,
  type StatusOverviewConfig,
  type StatusOverviewCredential
} from '../../src/status-workflow.js';
import { FakeStatusClock, FakeStatusReadModel } from '../fakes/strict-status-boundaries.js';

const GENERATED_AT = '2026-02-01T00:00:00.000Z';
const STATE_AT = '2026-01-01T00:02:00.000Z';

function availableConfig(): StatusOverviewConfig {
  return {
    state: 'AVAILABLE',
    registryUrl: 'https://registry.npmjs.org',
    publishMode: 'stage',
    trustPermission: 'stage-only',
    writeConcurrency: 1,
    evidenceSource: 'local',
    at: GENERATED_AT
  };
}

function candidateCredentials(): StatusOverviewCredential[] {
  return ['npmLogin', 'npmWhoami', 'credentialChallenge'].map((name) => ({
    name,
    state: 'NEEDS_USER_ACTION',
    evidence: 'candidate',
    detail: 'not probed in offline/local mode',
    at: GENERATED_AT
  }));
}

function seededReadModel(): FakeStatusReadModel {
  const model = new FakeStatusReadModel();
  model.addRun({
    runId: 'run-1',
    batchId: 'batch-1',
    account: 'publisher',
    status: 'completed',
    updatedAt: STATE_AT
  });
  Object.assign(model, {
    listRunIds: () => [...model.runs.keys()],
    listAccountReferences: () => [{
      account: 'publisher',
      registryUrl: 'https://registry.npmjs.org',
      lastRunId: 'run-1',
      firstSeenAt: STATE_AT
    }],
    listTrustConfigs: () => [{
      packageName: '@scope/pkg',
      repository: 'acme/repo',
      workflow: 'publish.yml',
      lastAppliedAt: STATE_AT,
      lastRunId: 'run-1'
    }]
  });
  return model;
}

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

test('runStatusOverview reports account, config, credential, batch and Trust state with evidence source and time', () => {
  const result = runStatusOverview({
    readModel: seededReadModel(),
    config: availableConfig(),
    credentials: candidateCredentials(),
    clock: new FakeStatusClock(Date.parse(GENERATED_AT))
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(result.report.overall, 'AVAILABLE');
  assert.equal(result.report.evidenceSource, 'local');
  assert.equal(result.report.generatedAt, GENERATED_AT);
  assert.equal(result.report.config.state, 'AVAILABLE');
  assert.equal(result.report.credentials.length, 3);
  assert.equal(result.report.runs.length, 1);
  assert.equal(result.report.runs[0]?.runId, 'run-1');
  assert.equal(result.report.trust.entries.length, 1);
  assert.deepEqual(result.report.degraded, []);
  assert.match(result.output, /^STATUS OVERVIEW: overall=AVAILABLE /);
  assert.match(result.output, /evidenceSource=local generatedAt=2026-02-01T00:00:00\.000Z/);
  assert.match(result.output, /account account=publisher registry=https:\/\/registry\.npmjs\.org/);
  assert.match(result.output, /account .*evidence=local@2026-01-01T00:02:00\.000Z/);
  assert.match(result.output, /config state=AVAILABLE registry=https:\/\/registry\.npmjs\.org publishMode=stage trustPermission=stage-only/);
  assert.match(result.output, /config .*evidence=local@2026-02-01T00:00:00\.000Z/);
  assert.match(result.output, /credential npmLogin state=NEEDS_USER_ACTION evidence=candidate@2026-02-01T00:00:00\.000Z/);
  assert.match(result.output, /batch run run-1 status=completed account=publisher/);
  assert.match(result.output, /batch run .*evidence=local@2026-01-01T00:02:00\.000Z/);
  assert.match(result.output, /trust state=AVAILABLE entries=1 evidence=local@2026-02-01T00:00:00\.000Z/);
  assert.match(result.output, /trust entry package=@scope\/pkg repository=acme\/repo workflow=publish\.yml lastAppliedAt=2026-01-01T00:02:00\.000Z/);
});

test('runStatusOverview degrades truthfully when local snapshots are missing (never a stubbed success)', () => {
  const result = runStatusOverview({
    readModel: seededReadModel(),
    clock: new FakeStatusClock(Date.parse(GENERATED_AT))
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(result.report.overall, 'DEGRADED');
  assert.ok(result.report.degraded.includes('config'));
  assert.ok(result.report.degraded.includes('credentials'));
  assert.match(result.output, /^STATUS OVERVIEW: overall=DEGRADED /);
  assert.match(result.output, /config state=UNAVAILABLE evidence=none@2026-02-01T00:00:00\.000Z/);
  assert.match(result.output, /degraded=config,credentials/);
  assert.doesNotMatch(result.output, /^STATUS OVERVIEW: overall=AVAILABLE /);
});

test('runStatusOverview preserves a config policy block exit and never reports success', () => {
  const result = runStatusOverview({
    readModel: seededReadModel(),
    config: {
      state: 'REJECTED',
      evidenceSource: 'none',
      at: GENERATED_AT,
      detail: 'CONFIG REJECTED: field=token value=[REDACTED]',
      exitCode: EXIT_CODES.policyBlock
    },
    credentials: candidateCredentials(),
    clock: new FakeStatusClock(Date.parse(GENERATED_AT))
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(result.report.overall, 'DEGRADED');
  assert.match(result.output, /config state=REJECTED/);
  assert.match(result.output, /\[REDACTED\]/);
  assert.doesNotMatch(result.output, /^STATUS OVERVIEW: overall=AVAILABLE /);
});

test('createStatusOverviewInputs reads non-secret config fields and candidate credential states only', () => {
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
    writeConcurrency: 1
  });
  const inputs = createStatusOverviewInputs({
    configText,
    doctorInputs: createLocalDoctorInputs({}, 'v24.22.2', '/usr/bin/node'),
    at: GENERATED_AT
  });
  assert.equal(inputs.config.state, 'AVAILABLE');
  assert.equal(inputs.config.registryUrl, 'https://registry.npmjs.org');
  assert.equal(inputs.config.publishMode, 'stage');
  assert.equal(inputs.config.trustPermission, 'stage-only');
  assert.equal(inputs.config.evidenceSource, 'local');
  assert.deepEqual(
    inputs.credentials.map((credential) => [credential.name, credential.state]),
    [
      ['npmLogin', 'NEEDS_USER_ACTION'],
      ['npmWhoami', 'NEEDS_USER_ACTION'],
      ['credentialChallenge', 'NEEDS_USER_ACTION']
    ]
  );
  const result = runStatusOverview({
    readModel: seededReadModel(),
    config: inputs.config,
    credentials: inputs.credentials,
    clock: new FakeStatusClock(Date.parse(GENERATED_AT))
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.ok(!result.output.includes('password'));
});

test('status route fails closed without a backend and never reaches spawn, registry or config-write boundaries', () => {
  const traps = trappingBoundaries();
  const result = routeCommand(['status'], {
    spawn: traps.spawn,
    registry: traps.registry,
    configWrite: traps.configWrite
  });
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /STATUS USAGE ERROR:/);
});

test('status route renders an injected read-only overview with zero side effects', () => {
  const traps = trappingBoundaries();
  const inputs = createStatusOverviewInputs({
    configText: JSON.stringify({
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
      writeConcurrency: 1
    }),
    doctorInputs: createLocalDoctorInputs({}, 'v24.22.2', '/usr/bin/node'),
    at: GENERATED_AT
  });
  const result = routeCommand(['status'], {
    statusBackend: seededReadModel(),
    statusOverview: inputs,
    spawn: traps.spawn,
    registry: traps.registry,
    configWrite: traps.configWrite
  });
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /^STATUS OVERVIEW: overall=AVAILABLE /);
  assert.match(result.stdout, /batch run run-1/);
  assert.equal(result.stderr, '');
});
