// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  COMMANDS,
  routeCommand,
  STATUS_STATE_FILE_ENV,
  type RouteContext
} from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { planManifest } from '../../src/manifest.js';
import { runCli } from '../../src/cli.js';
import {
  createBatchRunRouteContext,
  createCancelRouteContext,
  createResumeRouteContext
} from '../../src/scheduler-edge.js';
import { SchedulerStore } from '../../src/scheduler-store.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';

const MANIFEST_PATH = fileURLToPath(new URL('../fixtures/batch-plan/manifest.json', import.meta.url));
const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Parameters<typeof planManifest>[0]['manifest'];
const plan = (() => {
  const result = planManifest({ manifest });
  if (!result.ok) throw new Error(result.error);
  return result;
})();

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

function assertNoSecret(output: string): void {
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    assert.ok(!output.includes(sentinel), `${label} sentinel leaked`);
  }
}

test('secret-bearing approval is blocked with redaction before any store or write boundary', () => {
  const store = memoryStore();
  const calls: string[] = [];
  const approval = {
    plan,
    candidateArtifactDigest: TEST_SENTINELS.openai,
    capability: {
      manifestHash: plan.manifestHash,
      operations: ['npm-version'],
      candidateArtifactDigest: TEST_SENTINELS.openai,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString()
    }
  };
  const result = routeCommand(
    ['batch', 'run'],
    createBatchRunRouteContext(['batch', 'run'], { store, approval, calls, ...traps(calls) })
  );

  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /APPROVAL BLOCKED/);
  assert.match(result.stderr, /\[REDACTED\]/);
  assertNoSecret(result.stdout + result.stderr);
  assert.deepEqual(store.listRunIds(), []);
  assert.deepEqual(calls, []);
});

test('secret-bearing run ids are rejected by resume and cancel with redaction and zero calls', () => {
  for (const args of [['resume', TEST_SENTINELS.github], ['cancel', TEST_SENTINELS.jwt]]) {
    const store = memoryStore();
    const calls: string[] = [];
    const context: RouteContext | undefined = args[0] === 'resume'
      ? createResumeRouteContext(args, { store, calls, ...traps(calls) })
      : createCancelRouteContext(args, { store, calls, ...traps(calls) });
    const result = routeCommand(args, context);

    assert.equal(result.exitCode, EXIT_CODES.policyBlock, JSON.stringify(args));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /\[REDACTED\]/);
    assertNoSecret(result.stdout + result.stderr);
    assert.deepEqual(store.listRunIds(), []);
    assert.deepEqual(calls, []);
  }
});

test('secret-bearing argv is rejected through the real CLI without echoing the sentinel', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'npm-passkey-c8-security-'));
  const statePath = join(directory, 'state.db');
  const previous = process.env[STATUS_STATE_FILE_ENV];
  try {
    const connection = new DatabaseSync(statePath);
    new SchedulerStore({ connection }).connection.close();
    process.env[STATUS_STATE_FILE_ENV] = statePath;
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exitCode = await runCli(['resume', TEST_SENTINELS.aws], {
      writeStdout: (text) => stdout.push(text),
      writeStderr: (text) => stderr.push(text)
    });
    const output = `${stdout.join('')}${stderr.join('')}`;

    assert.equal(exitCode, EXIT_CODES.policyBlock);
    assert.equal(stdout.join(''), '');
    assert.match(output, /\[REDACTED\]/);
    assertNoSecret(output);
  } finally {
    if (previous === undefined) delete process.env[STATUS_STATE_FILE_ENV];
    else process.env[STATUS_STATE_FILE_ENV] = previous;
    rmSync(directory, { recursive: true, force: true });
  }
});

test('registry-unavailable reconciliation never claims success from the public edge', () => {
  const store = memoryStore();
  const calls: string[] = [];
  store.createRun({
    runId: 'run-security-unknown',
    batchId: 'batch-security',
    manifestHash: plan.manifestHash,
    registryUrl: 'https://registry.npmjs.org/',
    account: 'security-publisher'
  });
  store.appendOperation({
    runId: 'run-security-unknown',
    operationId: 'op-unknown',
    catalogId: 'npm-publish',
    riskClass: 'destructive',
    dependsOn: [],
    isRepeatable: false,
    executable: true
  });
  for (const state of ['PREFLIGHT_OK', 'AUTH_PENDING', 'AUTHENTICATED', 'EXECUTING'] as const) {
    store.transitionOperation('run-security-unknown', 'op-unknown', state);
  }
  store.transitionOperation('run-security-unknown', 'op-unknown', 'UNKNOWN_OUTCOME');
  const attemptsBefore = store.getOperation('run-security-unknown', 'op-unknown')?.attempts;

  const result = routeCommand(
    ['resume', 'run-security-unknown'],
    createResumeRouteContext(['resume', 'run-security-unknown'], { store, calls, ...traps(calls) })
  );

  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /verdict=registry-unavailable/);
  assert.match(result.stdout, /state=UNKNOWN_OUTCOME/);
  assert.ok(!/verdict=applied-verified/.test(result.stdout));
  assert.equal(store.getOperation('run-security-unknown', 'op-unknown')?.attempts, attemptsBefore);
  assert.deepEqual(calls, []);
});

test('scheduler edge and command registry sources contain no process, network, or file-write boundaries', () => {
  const source = [
    fileURLToPath(new URL('../../src/scheduler-edge.ts', import.meta.url)),
    fileURLToPath(new URL('../../src/commands.ts', import.meta.url))
  ].map((path) => readFileSync(path, 'utf8')).join('\n');

  for (const forbidden of [
    'node:child_process',
    'spawn(',
    'execFile(',
    'fetch(',
    'writeFile',
    'appendFile',
    'unlink',
    'mkdir'
  ]) {
    assert.ok(!source.includes(forbidden), `unexpected boundary in scheduler CLI source: ${forbidden}`);
  }
  for (const name of ['batch run', 'resume <id>', 'cancel <id>']) {
    assert.equal(COMMANDS.find((command) => command.name === name)?.status, 'available');
  }
});
