// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAuthRouteContext } from '../../src/auth-edge.js';
import { COMMANDS, renderHelp, routeCommand, type CommandSpec, type RouteContext } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';

const CLI_PATH = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SENTINEL = 'ghp_contractsentinel0123456789';

function spawnCli(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, ['--import', 'tsx', CLI_PATH, ...args], {
    cwd: ROOT,
    encoding: 'utf8'
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function commandNamed(name: string): CommandSpec {
  const command = COMMANDS.find((candidate) => candidate.name === name);
  assert.ok(command, `missing registry command: ${name}`);
  return command;
}

test('contract: auth list is available and help matches registry inputs/effects/confirmations', () => {
  const command = commandNamed('auth list');
  assert.equal(command.status, 'available');
  assert.match(command.inputs, /none/);
  assert.match(command.effects, /read-only/);
  assert.doesNotMatch(command.effects, /future/);
  assert.match(command.confirmations, /read-only/);

  const help = renderHelp();
  const lines = help.split('\n');
  const index = lines.indexOf('- auth list [available]');
  assert.ok(index >= 0, 'auth list must be available in help');
  assert.equal(lines[index + 1], `  Inputs: ${command.inputs}`);
  assert.equal(lines[index + 2], `  Effects: ${command.effects}`);
  assert.equal(lines[index + 3], `  Confirmations: ${command.confirmations}`);
});

test('contract: auth test is available and help matches registry inputs/effects/confirmations', () => {
  const command = commandNamed('auth test');
  assert.equal(command.status, 'available');
  assert.match(command.inputs, /none/);
  assert.match(command.effects, /local|read-only/i);
  assert.doesNotMatch(command.effects, /future/);
  assert.match(command.confirmations, /manual gate/i);

  const help = renderHelp();
  const lines = help.split('\n');
  const index = lines.indexOf('- auth test [available]');
  assert.ok(index >= 0, 'auth test must be available in help');
  assert.equal(lines[index + 1], `  Inputs: ${command.inputs}`);
  assert.equal(lines[index + 2], `  Effects: ${command.effects}`);
  assert.equal(lines[index + 3], `  Confirmations: ${command.confirmations}`);
});

test('contract: real CLI auth list exits 0 with a complete sanitized provider inventory', () => {
  const { status, stdout, stderr } = spawnCli(['auth', 'list']);
  assert.equal(status, EXIT_CODES.success, `stderr=${stderr}`);
  assert.equal(stderr, '');
  assert.match(stdout, /^AUTH PROVIDER INVENTORY:/m);
  for (const type of ['passkey', 'totp', 'session', 'password', 'manual', 'oidc']) {
    assert.match(stdout, new RegExp(`- ${type}:`));
  }
  assert.match(stdout, /realChallengeGate=PENDING/);
  assert.match(stdout, /secretsRead=0 remoteCalls=0 childProcesses=0/);
  assert.ok(!stdout.includes(SENTINEL));
});

test('contract: real CLI auth test exits 0 with classifier checks and a pending real gate', () => {
  const { status, stdout, stderr } = spawnCli(['auth', 'test']);
  assert.equal(status, EXIT_CODES.success, `stderr=${stderr}`);
  assert.equal(stderr, '');
  assert.match(stdout, /^AUTH SELF TEST:/m);
  for (const name of ['session', 'totp', 'webauthn', 'unknown']) {
    assert.match(stdout, new RegExp(`check=${name} `));
  }
  assert.match(stdout, /check=unknown kind=unknown decision=needs-user-action exit=4 provider=none writes=0 manualGate=PENDING result=PASS/);
  assert.match(stdout, /realChallengeGate=PENDING/);
  assert.match(stdout, /secretsRead=0 remoteCalls=0 childProcesses=0/);
  assert.ok(!stdout.includes(SENTINEL));
});

test('contract: auth help variants and injected routes stay side-effect free', () => {
  for (const args of [['auth', 'list', '--help'], ['auth', 'test', '--help']]) {
    const { status, stdout, stderr } = spawnCli(args);
    assert.equal(status, EXIT_CODES.success, JSON.stringify(args));
    assert.equal(stderr, '');
    assert.match(stdout, /^- auth (list|test) \[available\]$/m);
  }

  const calls: string[] = [];
  const record = (label: string): never => {
    calls.push(label);
    throw new Error(`unexpected external call: ${label}`);
  };
  const context: RouteContext = {
    ...createAuthRouteContext(),
    spawn: (...args: unknown[]) => record(`spawn:${JSON.stringify(args)}`),
    registry: {
      publish: (...args: unknown[]) => record(`registry.publish:${JSON.stringify(args)}`),
      write: (...args: unknown[]) => record(`registry.write:${JSON.stringify(args)}`)
    }
  };
  for (const args of [['auth', 'list'], ['auth', 'test']]) {
    const result = routeCommand(args, context);
    assert.equal(result.exitCode, EXIT_CODES.success, result.stderr);
    assert.equal(result.stderr, '');
  }
  assert.deepEqual(calls, []);
});
