// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { COMMANDS } from '../../src/commands.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';

const CLI_PATH = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
const ROOT = fileURLToPath(new URL('../..', import.meta.url));

const UNSUPPORTED_COMMANDS = [
  ['batch', 'run'], ['resume', 'run-1'], ['cancel', 'run-1'],
  ['publish', 'bootstrap'], ['publish', 'direct'], ['publish', 'stage'],
  ['stage', 'list'], ['stage', 'inspect', 'stage-1'], ['stage', 'approve', 'stage-1'], ['stage', 'reject', 'stage-1'],
  ['trust', 'apply'], ['trust', 'list'], ['trust', 'verify', 'trust-1'], ['trust', 'revoke', 'trust-1'], ['status'],
  ['verify', '--batch', 'batch-1'], ['workflow', 'generate'],
  ['token'], ['package'], ['profile']
];

function runCli(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [
    '--import', 'tsx',
    CLI_PATH,
    ...args
  ], { cwd: ROOT, encoding: 'utf8' });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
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
      'stage list', 'stage inspect', 'stage approve', 'stage reject', 'trust apply', 'trust list', 'trust verify',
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
    assert.match(stdout, /^- exec -- <npm args> \[available\]$/m);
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
