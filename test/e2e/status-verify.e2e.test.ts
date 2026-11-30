// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { runCli } from '../../src/cli.js';
import { STATUS_STATE_FILE_ENV } from '../../src/commands.js';
import { SchedulerStore } from '../../src/scheduler-store.js';
import { STATUS_DEBUG_ENV } from '../../src/status-edge.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';

// E2E: full CLI-process flows over INJECTED temp-file state.
// Every byte of run state below is local mock evidence: NO real npm account,
// NO real Registry, NO network, NO remote write anywhere in this file.

const CLI_PATH = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const RUN_ID = 'run-e2e-status-1';
const APPROVED_DIGEST = 'sha256:' + 'b'.repeat(64);

interface TempState {
  dbPath: string;
  dir: string;
}

function seedMockState(): TempState {
  const dir = mkdtempSync(join(tmpdir(), 'npm-passkey-e2e-'));
  const dbPath = join(dir, 'scheduler-state.sqlite');
  const store = new SchedulerStore({ connection: new DatabaseSync(dbPath) });
  store.createRun({
    runId: RUN_ID,
    batchId: 'batch-e2e-1',
    manifestHash: 'sha256:' + 'a'.repeat(64),
    registryUrl: 'https://registry.npmjs.org',
    account: 'publisher'
  });
  store.recordTrustConfig({
    runId: RUN_ID,
    packageName: '@e2e/mock-pkg',
    repository: 'e2e/repo',
    workflow: 'publish.yml',
    appliedAt: '2026-01-01T00:00:00.000Z'
  });
  store.appendOperation({
    runId: RUN_ID,
    operationId: 'op-publish',
    catalogId: 'publish direct',
    packageName: '@e2e/mock-pkg',
    riskClass: 'state-changing',
    dependsOn: [],
    isRepeatable: true,
    executable: true
  });
  store.setOperationExpectedDigest(RUN_ID, 'op-publish', APPROVED_DIGEST);
  store.transitionOperation(RUN_ID, 'op-publish', 'PREFLIGHT_OK');
  store.transitionOperation(RUN_ID, 'op-publish', 'EXECUTING');
  store.transitionOperation(
    RUN_ID,
    'op-publish',
    'VERIFYING',
    'mock evidence only: local executor reported digest match'
  );
  store.transitionOperation(
    RUN_ID,
    'op-publish',
    'SUCCEEDED',
    'mock evidence only: published and verified'
  );
  store.setOperationReconcileVerdict(RUN_ID, 'op-publish', 'applied-verified');
  store.setRunStatus(RUN_ID, 'completed');
  store.connection.close();
  return { dbPath, dir };
}

function writeConfigFile(dir: string, extra: Record<string, unknown> = {}): string {
  const path = join(dir, 'config.json');
  writeFileSync(path, JSON.stringify({
    schemaVersion: 1,
    registryUrl: 'https://registry.npmjs.org',
    keepassCliPath: join(dir, 'keepassxc-cli'),
    databasePath: join(dir, 'vault.kdbx'),
    entryReference: 'npm/publisher',
    browserEngine: 'chromium',
    profilePolicy: 'managed',
    providerPreference: 'passkey',
    publishMode: 'stage',
    trustPermission: 'stage-only',
    writeConcurrency: 1,
    ...extra
  }), 'utf8');
  return path;
}

function spawnCli(args: readonly string[], env: Record<string, string>) {
  const result = spawnSync(process.execPath, [
    '--import', 'tsx',
    CLI_PATH,
    ...args
  ], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env } });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

let seeded: TempState | undefined;

function state(): TempState {
  if (seeded === undefined) seeded = seedMockState();
  return seeded;
}

test('e2e status with a state-file path that does not exist exits 2 and creates no file (read-only edge)', () => {
  const missingPath = join(tmpdir(), `npm-passkey-e2e-missing-${Date.now()}.sqlite`);
  const { status, stdout, stderr } = spawnCli(['status', 'run-anything'], { [STATUS_STATE_FILE_ENV]: missingPath });
  assert.equal(status, 2);
  assert.equal(stdout, '');
  assert.match(stderr, /state file does not exist/);
  assert.ok(!existsSync(missingPath), 'read-only status edge must not create a state database');
});

test('e2e verify with a state-file path that does not exist exits 2 and creates no file (read-only edge)', () => {
  const missingPath = join(tmpdir(), `npm-passkey-e2e-missing-verify-${Date.now()}.sqlite`);
  const { status, stdout, stderr } = spawnCli(['verify', 'run-anything'], { [STATUS_STATE_FILE_ENV]: missingPath });
  assert.equal(status, 2);
  assert.equal(stdout, '');
  assert.match(stderr, /state file does not exist/);
  assert.ok(!existsSync(missingPath), 'read-only verify edge must not create a state database');
});

test.after(() => {
  // Strict cleanup: the read-only edge now closes its SQLite handle after each
  // route result, so the temp state must be removable.
  if (seeded !== undefined) rmSync(seeded.dir, { recursive: true, force: true });
});

test('e2e status over a spawned CLI reports run identity, local evidence, and provenance (exit 0)', () => {
  const { dbPath } = state();
  const { status, stdout, stderr } = spawnCli(['status', RUN_ID], { [STATUS_STATE_FILE_ENV]: dbPath });
  assert.equal(stderr, '');
  assert.equal(status, 0);
  assert.match(stdout, /run=run-e2e-status-1/);
  assert.match(stdout, /batch=batch-e2e-1/);
  assert.match(stdout, /runStatus=completed/);
  assert.match(stdout, /manifestHash=sha256:/);
  assert.match(stdout, /operation op-publish state=SUCCEEDED/);
  assert.match(stdout, /evidence=local@/);
  assert.match(stdout, /postcondition=observed-verified/);
  assert.doesNotMatch(stdout, /overall=VERIFIED/); // status never claims remote success
});

test('e2e status on an unknown run exits 2 with a usage error', () => {
  const { dbPath } = state();
  const { status, stdout, stderr } = spawnCli(['status', 'run-e2e-missing'], { [STATUS_STATE_FILE_ENV]: dbPath });
  assert.equal(status, 2);
  assert.equal(stdout, '');
  assert.match(stderr, /unknown run run-e2e-missing/);
});

test('e2e status with a secret sentinel in argv exits 2 with the sentinel redacted', () => {
  const { dbPath } = state();
  const { status, stdout, stderr } = spawnCli(['status', TEST_SENTINELS.openai], { [STATUS_STATE_FILE_ENV]: dbPath });
  assert.equal(status, 2);
  assert.equal(stdout, '');
  assert.ok(!stdout.includes(TEST_SENTINELS.openai));
  assert.ok(!stderr.includes(TEST_SENTINELS.openai));
  assert.match(stderr, /\[REDACTED\]/);
});

test('e2e verify without a connected gate stays PENDING (exit 4) and never stubs success', () => {
  const { dbPath } = state();
  const { status, stdout, stderr } = spawnCli(['verify', RUN_ID], { [STATUS_STATE_FILE_ENV]: dbPath });
  assert.equal(stderr, '');
  assert.equal(status, 4);
  assert.match(stdout, /overall=PENDING/);
  assert.match(stdout, /gateEvidenceSource=none/);
  assert.match(stdout, /realGate=pending/);
  assert.match(stdout, /check op-publish check=PENDING/);
  assert.match(stdout, /verification gate not connected/);
  assert.doesNotMatch(stdout, /overall=VERIFIED/);
});

test('e2e debug mode adds transition history through the CLI; normal mode omits it', () => {
  const { dbPath } = state();
  const normal = spawnCli(['status', RUN_ID], { [STATUS_STATE_FILE_ENV]: dbPath });
  assert.equal(normal.status, 0);
  assert.doesNotMatch(normal.stdout, /transition 0 DISCOVERED->PREFLIGHT_OK/);
  const debug = spawnCli(['status', RUN_ID], {
    [STATUS_STATE_FILE_ENV]: dbPath,
    [STATUS_DEBUG_ENV]: '1'
  });
  assert.equal(debug.status, 0);
  assert.match(debug.stdout, /transition 0 DISCOVERED->PREFLIGHT_OK/);
  assert.match(debug.stdout, /transition 3 VERIFYING->SUCCEEDED/);
});

test('e2e runCli in-process multi-command flow: help, status, verify over injected state', async () => {
  const { dbPath } = state();
  const previous = process.env[STATUS_STATE_FILE_ENV];
  process.env[STATUS_STATE_FILE_ENV] = dbPath;
  try {
    const helpOut: string[] = [];
    const helpErr: string[] = [];
    assert.equal(await runCli(['--help'], { writeStdout: (t) => helpOut.push(t), writeStderr: (t) => helpErr.push(t) }), 0);
    assert.match(helpOut.join(''), /status <runId> \[available\]/);
    assert.match(helpOut.join(''), /^- setup \[available\]$/m);
    assert.doesNotMatch(helpOut.join(''), /^- verify <runId> \[available\]$/m);

    const statusOut: string[] = [];
    const statusErr: string[] = [];
    const statusExit = await runCli(['status', RUN_ID], { writeStdout: (t) => statusOut.push(t), writeStderr: (t) => statusErr.push(t) });
    assert.equal(statusExit, 0);
    assert.match(statusOut.join(''), /run=run-e2e-status-1/);

    const verifyOut: string[] = [];
    const verifyErr: string[] = [];
    const verifyExit = await runCli(['verify', RUN_ID], { writeStdout: (t) => verifyOut.push(t), writeStderr: (t) => verifyErr.push(t) });
    assert.equal(verifyExit, 4);
    assert.match(verifyOut.join(''), /overall=PENDING/);
  } finally {
    if (previous === undefined) delete process.env[STATUS_STATE_FILE_ENV];
    else process.env[STATUS_STATE_FILE_ENV] = previous;
  }
});

test('e2e no-argument status reports account/config/credential/batch/Trust with local evidence (exit 0)', () => {
  const { dbPath, dir } = state();
  const configPath = writeConfigFile(dir);
  const { status, stdout, stderr } = spawnCli(['status'], {
    [STATUS_STATE_FILE_ENV]: dbPath,
    NPM_PASSKEY_CONFIG_PATH: configPath
  });
  assert.equal(stderr, '');
  assert.equal(status, 0);
  assert.match(stdout, /^STATUS OVERVIEW: overall=AVAILABLE .*evidenceSource=local generatedAt=/m);
  assert.match(stdout, /account account=publisher registry=https:\/\/registry\.npmjs\.org lastRunId=run-e2e-status-1/);
  assert.match(stdout, /config state=AVAILABLE registry=https:\/\/registry\.npmjs\.org publishMode=stage trustPermission=stage-only/);
  assert.match(stdout, /credential npmLogin state=NEEDS_USER_ACTION evidence=candidate@/);
  assert.match(stdout, /credential npmWhoami state=NEEDS_USER_ACTION evidence=candidate@/);
  assert.match(stdout, /credential credentialChallenge state=NEEDS_USER_ACTION evidence=candidate@/);
  assert.match(stdout, /batch run run-e2e-status-1 status=completed account=publisher/);
  assert.match(stdout, /trust state=AVAILABLE entries=1/);
  assert.match(stdout, /trust entry package=@e2e\/mock-pkg repository=e2e\/repo/);
  assert.match(stdout, /no remote reads or writes/);
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    assert.ok(!stdout.includes(sentinel), `${label} sentinel in stdout`);
  }
});

test('e2e no-argument status with a missing state file exits 2 and creates no database', () => {
  const missingPath = join(tmpdir(), `npm-passkey-e2e-overview-missing-${Date.now()}.sqlite`);
  const { status, stdout, stderr } = spawnCli(['status'], { [STATUS_STATE_FILE_ENV]: missingPath });
  assert.equal(status, 2);
  assert.equal(stdout, '');
  assert.match(stderr, /state file does not exist/);
  assert.ok(!existsSync(missingPath), 'status overview must not create a state database');
});

test('e2e no-argument status rejects a secret-bearing config with exit 3 and no sentinel leak', () => {
  const { dbPath, dir } = state();
  const configPath = writeConfigFile(dir, { token: TEST_SENTINELS.openai });
  const { status, stdout, stderr } = spawnCli(['status'], {
    [STATUS_STATE_FILE_ENV]: dbPath,
    NPM_PASSKEY_CONFIG_PATH: configPath
  });
  assert.equal(status, 3);
  assert.match(stdout, /config state=REJECTED/);
  assert.match(stdout, /\[REDACTED\]/);
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    assert.ok(!stdout.includes(sentinel), `${label} sentinel in stdout`);
    assert.ok(!stderr.includes(sentinel), `${label} sentinel in stderr`);
  }
  assert.ok(existsSync(dbPath), 'existing state must remain readable and untouched');
});

test('e2e verify --batch over a spawned CLI stays PENDING without a connected gate (exit 4)', () => {
  const { dbPath } = state();
  const { status, stdout, stderr } = spawnCli(['verify', '--batch', RUN_ID], { [STATUS_STATE_FILE_ENV]: dbPath });
  assert.equal(stderr, '');
  assert.equal(status, 4);
  assert.match(stdout, /^run=run-e2e-status-1/m);
  assert.match(stdout, /overall=PENDING/);
  assert.match(stdout, /gateEvidenceSource=none/);
  assert.match(stdout, /realGate=pending/);
  assert.match(stdout, /evidence=local@/);
  assert.doesNotMatch(stdout, /overall=VERIFIED/);
});

test('e2e verify --batch fails closed on a missing state file and on a secret-bearing id', () => {
  const missingPath = join(tmpdir(), `npm-passkey-e2e-batch-verify-missing-${Date.now()}.sqlite`);
  const missing = spawnCli(['verify', '--batch', 'batch-1'], { [STATUS_STATE_FILE_ENV]: missingPath });
  assert.equal(missing.status, 2);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /state file does not exist/);
  assert.ok(!existsSync(missingPath));

  const { dbPath } = state();
  const secret = spawnCli(['verify', '--batch', TEST_SENTINELS.github], { [STATUS_STATE_FILE_ENV]: dbPath });
  assert.equal(secret.status, 2);
  assert.equal(secret.stdout, '');
  assert.match(secret.stderr, /\[REDACTED\]/);
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    assert.ok(!secret.stdout.includes(sentinel), `${label} sentinel in stdout`);
    assert.ok(!secret.stderr.includes(sentinel), `${label} sentinel in stderr`);
  }
});

test('e2e runCli in-process canonical status/verify --batch flow over injected state', async () => {
  const { dbPath, dir } = state();
  const previousState = process.env[STATUS_STATE_FILE_ENV];
  const previousConfig = process.env.NPM_PASSKEY_CONFIG_PATH;
  const configPath = writeConfigFile(dir);
  process.env[STATUS_STATE_FILE_ENV] = dbPath;
  process.env.NPM_PASSKEY_CONFIG_PATH = configPath;
  try {
    const statusOut: string[] = [];
    const statusErr: string[] = [];
    assert.equal(await runCli(['status'], {
      writeStdout: (text) => statusOut.push(text),
      writeStderr: (text) => statusErr.push(text)
    }), 0);
    assert.equal(statusErr.join(''), '');
    assert.match(statusOut.join(''), /^STATUS OVERVIEW: overall=AVAILABLE/m);
    assert.match(statusOut.join(''), /credential credentialChallenge state=NEEDS_USER_ACTION/);

    const verifyOut: string[] = [];
    const verifyErr: string[] = [];
    assert.equal(await runCli(['verify', '--batch', RUN_ID], {
      writeStdout: (text) => verifyOut.push(text),
      writeStderr: (text) => verifyErr.push(text)
    }), 4);
    assert.equal(verifyErr.join(''), '');
    assert.match(verifyOut.join(''), /overall=PENDING/);
    assert.match(verifyOut.join(''), /realGate=pending/);
  } finally {
    if (previousState === undefined) delete process.env[STATUS_STATE_FILE_ENV];
    else process.env[STATUS_STATE_FILE_ENV] = previousState;
    if (previousConfig === undefined) delete process.env.NPM_PASSKEY_CONFIG_PATH;
    else process.env.NPM_PASSKEY_CONFIG_PATH = previousConfig;
  }
});
