// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { COMMANDS, STATUS_STATE_FILE_ENV } from '../../src/commands.js';
import { planManifest } from '../../src/manifest.js';
import { SchedulerStore } from '../../src/scheduler-store.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';

const CLI_PATH = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
const ROOT = fileURLToPath(new URL('../..', import.meta.url));

const UNSUPPORTED_COMMANDS = [
  ['token'], ['package'], ['profile']
];

function runCli(
  args: string[],
  env: NodeJS.ProcessEnv = {}
): { status: number | null; stdout: string; stderr: string } {
  const baseEnv = { ...process.env };
  delete baseEnv.NPM_PASSKEY_BATCH_APPROVAL;
  delete baseEnv.NPM_PASSKEY_WORKFLOW_INPUT;
  const result = spawnSync(process.execPath, [
    '--import', 'tsx',
    CLI_PATH,
    ...args
  ], { cwd: ROOT, encoding: 'utf8', env: { ...baseEnv, ...env } });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function approvalEnv(manifestPath: string): string {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Parameters<typeof planManifest>[0]['manifest'];
  const plan = planManifest({ manifest });
  if (!plan.ok) throw new Error(plan.error);
  const digest = `sha256:${'c'.repeat(64)}`;
  return JSON.stringify({
    manifestPath,
    candidateArtifactDigest: digest,
    capability: {
      manifestHash: plan.manifestHash,
      operations: ['npm-version'],
      candidateArtifactDigest: digest,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString()
    }
  });
}

function makeStateFile(path: string): void {
  new SchedulerStore({ connection: new DatabaseSync(path) }).connection.close();
}

test('help variants and no arguments exit 0 with full command-family matrix', () => {
  for (const args of [[], ['--help'], ['-h'], ['help']]) {
    const { status, stdout, stderr } = runCli(args);
    assert.equal(status, 0, JSON.stringify(args));
    assert.equal(stderr, '');
    for (const family of [
      'setup', 'doctor', 'status', 'auth test', 'auth list', 'exec -- <npm args>',
      'scan <dir>', 'batch plan <manifest>', 'batch run', 'resume <id>', 'cancel <id>',
      'verify', 'publish bootstrap', 'publish direct', 'publish stage',
      'stage list', 'stage inspect', 'stage download', 'stage approve', 'stage reject', 'trust apply', 'trust list', 'trust verify',
      'trust revoke', 'workflow generate', 'token', 'package', 'profile'
    ]) {
      assert.ok(stdout.includes(family), `${JSON.stringify(args)} missing ${family}`);
    }
    for (const label of ['available', 'planned', 'unsupported']) {
      assert.match(stdout, new RegExp(label, 'i'));
    }
    const seen = new Set<string>();
    for (const command of COMMANDS) {
      if (command.hidden === true) continue;
      if (seen.has(command.name)) continue;
      seen.add(command.name);
      const escaped = command.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assert.match(stdout, new RegExp(`^- ${escaped} \\[(${command.status})\\]$`, 'm'));
    }
    assert.match(stdout, /^- setup \[available\]$/m);
    assert.match(stdout, /^- status \[available\]$/m);
    assert.match(stdout, /^- verify --batch <id> \[available\]$/m);
    assert.match(stdout, /^- exec -- <npm args> \[available\]$/m);
    assert.match(stdout, /^- publish bootstrap \[available\]$/m);
    assert.match(stdout, /^- publish direct \[available\]$/m);
    assert.match(stdout, /^- publish stage \[available\]$/m);
    for (const name of ['stage list', 'stage inspect', 'stage download', 'stage approve', 'stage reject']) {
      assert.match(stdout, new RegExp(`^- ${name} \\[available\\]$`, 'm'), name);
    }
    for (const name of ['trust apply <package>', 'trust list', 'trust verify <package>', 'trust revoke <package>']) {
      assert.match(stdout, new RegExp(`^- ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\[available\\]$`, 'm'), name);
    }
    for (const alias of ['inspect', 'approve', 'reject', 'list', 'revoke']) {
      assert.doesNotMatch(stdout, new RegExp(`^- ${alias} \\[`, 'm'), alias);
    }
    assert.match(stdout, /experimental-only-unsupported/);
    assert.doesNotMatch(stdout, /^- verify <runId> \[available\]$/m);
    assert.match(stdout, /Inputs:/);
    assert.match(stdout, /Effects:/);
    assert.match(stdout, /Confirmations:/);
  }
});

test('all planned and unsupported commands exit 4 with UNSUPPORTED and no side effects', () => {
  for (const args of UNSUPPORTED_COMMANDS) {
    const { status, stdout, stderr } = runCli(args);
    assert.equal(status, 4, JSON.stringify(args));
    assert.match(stdout, /UNSUPPORTED: .* is planned but not implemented/);
    assert.equal(stderr, '');
  }
});

test('workflow generate is an available local generator that fails closed without reviewed input', () => {
  const help = runCli(['--help']);
  assert.match(help.stdout, /^- workflow generate \[available\]$/m);
  const result = runCli(['workflow', 'generate']);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /NPM_PASSKEY_WORKFLOW_INPUT/);
  assertNoSentinels(result.stdout + result.stderr);
});

test('stage lifecycle commands route through the real CLI with recording-only boundaries', () => {
  const listed = runCli(['stage', 'list']);
  assert.equal(listed.status, 0);
  assert.equal(listed.stderr, '');
  assert.match(listed.stdout, /STAGE LIST RECORDING RESULT: state=LISTED/);
  assert.match(listed.stdout, /records=0/);
  assert.match(listed.stdout, /realWrite=NONE/);

  const inspected = runCli(['stage', 'inspect', 'stage-cli-1']);
  assert.equal(inspected.status, 0);
  assert.match(inspected.stdout, /STAGE INSPECT RECORDING RESULT: state=INSPECTED/);
  assert.match(inspected.stdout, /stageId=stage-cli-1/);

  const approve = runCli(['stage', 'approve', 'stage-cli-1']);
  assert.equal(approve.status, 4);
  assert.equal(approve.stderr, '');
  assert.match(approve.stdout, /STAGE APPROVE RECORDING RESULT: state=NEEDS_USER_ACTION/);
  assert.match(approve.stdout, /APPROVAL CONFIRMATION REQUIRED/);
  assert.match(approve.stdout, /approvalRecord: /);

  const reject = runCli(['stage', 'reject', 'stage-cli-1']);
  assert.equal(reject.status, 4);
  assert.match(reject.stdout, /REJECT REQUIRES ITS OWN DESTRUCTIVE-ACTION CONFIRMATION/);
  assert.match(reject.stdout, /writeAttempts=0/);
  for (const result of [listed, inspected, approve, reject]) assertNoSentinels(result.stdout + result.stderr);
});

test('hidden bare-word aliases stay routable but absent from canonical help', () => {
  for (const alias of ['inspect', 'approve', 'reject']) {
    const result = runCli([alias, 'stage-cli-alias']);
    assert.ok(result.status === 0 || result.status === 4, alias);
    assert.doesNotMatch(result.stdout + result.stderr, /UNSUPPORTED|UNKNOWN COMMAND/, alias);
    assertNoSentinels(result.stdout + result.stderr);
  }
});

test('setup reports missing JSON as a usage error through the real CLI', () => {
  const { status, stdout, stderr } = runCli(['setup']);
  assert.equal(status, 2);
  assert.equal(stdout, '');
  assert.match(stderr, /MISSING ARGUMENT: setup <json>/);
});

test('doctor runs a read-only local snapshot through the real CLI', () => {
  const { status, stdout, stderr } = runCli(['doctor']);
  assert.ok(status === 0 || status === 3 || status === 4, `unexpected doctor exit ${status}`);
  assert.equal(stderr, '');
  assert.match(stdout, /^doctor: overall (READY|BLOCKED_BY_POLICY|NEEDS_USER_ACTION|NOT_CONFIGURED|AUTH_EXPIRED|UNSUPPORTED)$/m);
  assert.match(stdout, /^manual-windows-gate: PENDING$/m);
  assert.match(stdout, / next=configure an absolute KeePassXC CLI path/);
  for (const component of [
    'node', 'npm', 'registry', 'npmLogin', 'npmWhoami', 'keepassCli', 'keepassGui',
    'keepassDatabase', 'browser', 'git', 'passkeyMetadata', 'credentialChallenge'
  ]) {
    assert.ok(stdout.includes(`component=${component}`), component);
  }
});

test('exec runs a cataloged version shape through the truthful managed boundary', () => {
  const { status, stdout, stderr } = runCli(['exec', '--', '--version']);
  assert.equal(status, 0);
  assert.equal(stderr, '');
  assert.match(stdout, /catalogEntryId=npm-version/);
  assert.match(stdout, /verification=mock-or-contract-only/);
  assert.match(stdout, /manualGate=PENDING/);
  assert.match(stdout, /no real npm process, registry write, or authenticated challenge/);
  assert.ok(!stdout.includes('ghp_'));
  assert.ok(!stdout.includes('sk-'));
  assert.ok(!stderr.includes('ghp_'));
  assert.ok(!stderr.includes('sk-'));
});

test('exec accepts multiple npm arguments for a cataloged registry-read shape', () => {
  const { status, stdout, stderr } = runCli(['exec', '--', 'view', 'foo', 'version']);
  assert.equal(status, 0);
  assert.equal(stderr, '');
  assert.match(stdout, /catalogEntryId=npm-view-version/);
  assert.match(stdout, /verification=mock-or-contract-only/);
  assert.match(stdout, /manualGate=PENDING/);
});

test('exec rejects an unlisted npm shape before the process boundary', () => {
  const { status, stdout, stderr } = runCli(['exec', '--', 'publish']);
  assert.equal(status, 3);
  assert.equal(stdout, '');
  assert.match(stderr, /NPM EXEC REJECTED/);
  assert.match(stderr, /npm command catalog version 2/);
});

test('batch plan prints a read-only dry run through the real CLI', () => {
  const manifestPath = fileURLToPath(new URL('../fixtures/batch-plan/manifest.json', import.meta.url));
  const { status, stdout, stderr } = runCli(['batch', 'plan', manifestPath]);
  assert.equal(status, 0);
  assert.equal(stderr, '');
  assert.match(stdout, /READ-ONLY DRY RUN/);
  assert.match(stdout, /manifestHash=sha256:[0-9a-f]{64}/);
  assert.match(stdout, /^0: npm-version risk=read-only status=supported$/m);
  assert.match(stdout, /^1: npm-publish risk=destructive status=unsupported separate per-action confirmation required$/m);
  assert.ok(!stdout.includes('catalogEntryId'));
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    assert.ok(!stdout.includes(sentinel), `${label} sentinel in stdout`);
    assert.ok(!stderr.includes(sentinel), `${label} sentinel in stderr`);
  }
});

test('batch run, resume, and cancel route through the real CLI with durable local state', () => {
  const directory = mkdtempSync(join(tmpdir(), 'npm-passkey-c8-cli-'));
  const statePath = join(directory, 'state.db');
  const manifestPath = fileURLToPath(new URL('../fixtures/batch-plan/manifest.json', import.meta.url));
  try {
    makeStateFile(statePath);
    const env: NodeJS.ProcessEnv = {
      [STATUS_STATE_FILE_ENV]: statePath,
      NPM_PASSKEY_BATCH_APPROVAL: approvalEnv(manifestPath)
    };

    const created = runCli(['batch', 'run'], env);
    assert.equal(created.status, 0);
    assert.equal(created.stderr, '');
    assert.match(created.stdout, /BATCH RUN LOCAL RECORD/);
    assert.match(created.stdout, /realExecution=PENDING/);
    assert.match(created.stdout, /writes=0/);
    assert.match(created.stdout, /manualGate=PENDING/);
    assertNoSentinels(created.stdout + created.stderr);
    const runId = /^runId=(run-[0-9a-zA-Z._-]+)$/m.exec(created.stdout)?.[1];
    assert.ok(runId, 'batch run must report a stable run id');

    const resumed = runCli(['resume', runId], env);
    assert.equal(resumed.status, 0);
    assert.equal(resumed.stderr, '');
    assert.match(resumed.stdout, /RESUME REPORT/);
    assert.match(resumed.stdout, /no blind retry/);
    assertNoSentinels(resumed.stdout + resumed.stderr);

    const cancelled = runCli(['cancel', runId], env);
    assert.equal(cancelled.status, 0);
    assert.equal(cancelled.stderr, '');
    assert.match(cancelled.stdout, /CANCEL REPORT/);
    assert.match(cancelled.stdout, /no rollback claimed/);
    assertNoSentinels(cancelled.stdout + cancelled.stderr);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('batch run without an approval exits 4 and creates no durable run', () => {
  const directory = mkdtempSync(join(tmpdir(), 'npm-passkey-c8-cli-gate-'));
  const statePath = join(directory, 'state.db');
  try {
    makeStateFile(statePath);
    const result = runCli(['batch', 'run'], { [STATUS_STATE_FILE_ENV]: statePath });
    assert.equal(result.status, 4);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /APPROVAL BLOCKED|BATCH RUN.*NEEDS USER ACTION/);
    assertNoSentinels(result.stdout + result.stderr);
    const connection = new DatabaseSync(statePath, { readOnly: true });
    try {
      assert.deepEqual(new SchedulerStore({ connection }).listRunIds(), []);
    } finally {
      connection.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('scheduler routes fail closed with exit 2 and never create a missing state database', () => {
  const directory = mkdtempSync(join(tmpdir(), 'npm-passkey-c8-cli-missing-'));
  const statePath = join(directory, 'absent.db');
  try {
    for (const args of [['batch', 'run'], ['resume', 'run-1'], ['cancel', 'run-1']]) {
      const result = runCli(args, { [STATUS_STATE_FILE_ENV]: statePath });
      assert.equal(result.status, 2, JSON.stringify(args));
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /USAGE ERROR/);
      assertNoSentinels(result.stdout + result.stderr);
    }
    assert.equal(existsSync(statePath), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('canonical status and verify --batch fail closed with exit 2 and create no missing state database', () => {
  const directory = mkdtempSync(join(tmpdir(), 'npm-passkey-c9-cli-missing-'));
  const statePath = join(directory, 'absent.db');
  try {
    for (const args of [['status'], ['verify', '--batch', 'batch-1']]) {
      const result = runCli(args, { [STATUS_STATE_FILE_ENV]: statePath });
      assert.equal(result.status, 2, JSON.stringify(args));
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /USAGE ERROR/);
      assertNoSentinels(result.stdout + result.stderr);
    }
    assert.equal(existsSync(statePath), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function assertNoSentinels(output: string): void {
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    assert.ok(!output.includes(sentinel), `${label} sentinel in CLI output`);
  }
}

test('unknown command with help token exits 2', () => {
  const { status, stdout, stderr } = runCli(['frobnicate', 'help']);
  assert.equal(status, 2);
  assert.equal(stdout, '');
  assert.match(stderr, /UNKNOWN COMMAND/);
});

test('unknown command exits 2 with sanitized actionable message', () => {
  const sentinel = 'github_pat_abcdef123456';
  const { status, stdout, stderr } = runCli(['frobnicate', sentinel]);
  assert.equal(status, 2);
  assert.equal(stdout, '');
  assert.match(stderr, /UNKNOWN COMMAND/);
  assert.match(stderr, /--help/);
  assert.ok(!stderr.includes(sentinel));
  assert.ok(!stdout.includes(sentinel));
});

test('missing required argument exits 2', () => {
  const { status, stderr } = runCli(['scan']);
  assert.equal(status, 2);
  assert.match(stderr, /MISSING ARGUMENT/);
});

test('secret sentinel is redacted from CLI exception and error text', () => {
  const sentinel = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature';
  const { status, stdout, stderr } = runCli([sentinel]);
  assert.equal(status, 2);
  assert.ok(!(stdout + stderr).includes(sentinel));
  assert.match(stderr, /\[REDACTED\]/);
});

test('CLI source contains no child-process, browser, credential, or remote-write calls', () => {
  const source = [
    readFileSync(CLI_PATH, 'utf8'),
    readFileSync(fileURLToPath(new URL('../../src/commands.ts', import.meta.url)), 'utf8'),
    readFileSync(fileURLToPath(new URL('../../src/doctor-edge.ts', import.meta.url)), 'utf8')
  ].join('\n');
  for (const forbidden of ['spawn(', 'execFile(', 'browser.open(', 'fetch(']) {
    assert.ok(!source.includes(forbidden), `unexpected side-effect boundary: ${forbidden}`);
  }
});
