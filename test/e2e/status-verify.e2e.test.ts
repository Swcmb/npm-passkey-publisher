// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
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

test('e2e runCli in-process multi-command flow: help, status, verify over injected state', () => {
  const { dbPath } = state();
  const previous = process.env[STATUS_STATE_FILE_ENV];
  process.env[STATUS_STATE_FILE_ENV] = dbPath;
  try {
    const helpOut: string[] = [];
    const helpErr: string[] = [];
    assert.equal(runCli(['--help'], { writeStdout: (t) => helpOut.push(t), writeStderr: (t) => helpErr.push(t) }), 0);
    assert.match(helpOut.join(''), /status <runId> \[available\]/);
    assert.match(helpOut.join(''), /^- setup \[available\]$/m);
    assert.doesNotMatch(helpOut.join(''), /^- verify <runId> \[available\]$/m);

    const statusOut: string[] = [];
    const statusErr: string[] = [];
    const statusExit = runCli(['status', RUN_ID], { writeStdout: (t) => statusOut.push(t), writeStderr: (t) => statusErr.push(t) });
    assert.equal(statusExit, 0);
    assert.match(statusOut.join(''), /run=run-e2e-status-1/);

    const verifyOut: string[] = [];
    const verifyErr: string[] = [];
    const verifyExit = runCli(['verify', RUN_ID], { writeStdout: (t) => verifyOut.push(t), writeStderr: (t) => verifyErr.push(t) });
    assert.equal(verifyExit, 4);
    assert.match(verifyOut.join(''), /overall=PENDING/);
  } finally {
    if (previous === undefined) delete process.env[STATUS_STATE_FILE_ENV];
    else process.env[STATUS_STATE_FILE_ENV] = previous;
  }
});
