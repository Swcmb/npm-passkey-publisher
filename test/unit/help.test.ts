// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { COMMANDS, renderHelp, renderUnknownCommand, routeCommand } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';

const HELP_ARGS = [[], ['--help'], ['-h'], ['help']];

for (const args of HELP_ARGS) {
  test(`routeCommand treats ${JSON.stringify(args)} as help`, () => {
    const result = routeCommand(args);
    assert.equal(result.exitCode, EXIT_CODES.success);
    assert.match(result.stdout, /Inputs:/);
  });
}

test('help includes every documented command family with a status and high-level details', () => {
  const help = renderHelp();

  for (const expected of [
    'setup', 'doctor', 'status',
    'auth test', 'auth list', 'exec -- <npm args>',
    'scan <dir>', 'batch plan <manifest>',
    'batch run', 'resume <id>', 'cancel <id>', 'verify',
    'publish bootstrap', 'publish direct', 'publish stage',
    'stage list', 'stage inspect', 'stage download', 'stage approve', 'stage reject',
    'trust apply', 'trust list', 'trust verify', 'trust revoke', 'workflow generate',
    'token', 'package', 'profile'
  ]) {
    assert.match(help, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  assert.match(help, /available|planned|unsupported/i);
  assert.match(help, /^- exec -- <npm args> \[available\]$/m);
  assert.match(help, /^- batch plan <manifest> \[available\]$/m);
  assert.match(help, /^- publish bootstrap \[available\]$/m);
  assert.match(help, /^- publish direct \[available\]$/m);
  assert.match(help, /^- publish stage \[available\]$/m);
  for (const name of ['stage list', 'stage inspect', 'stage download', 'stage approve', 'stage reject']) {
    assert.match(help, new RegExp(`^- ${name} \\[available\\]$`, 'm'), name);
  }
  for (const name of ['trust apply <package>', 'trust list', 'trust verify <package>', 'trust revoke <package>']) {
    assert.match(help, new RegExp(`^- ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\[available\\]$`, 'm'), name);
  }
  assert.match(help, /^- workflow generate \[available\]$/m);
  for (const alias of ['inspect', 'approve', 'reject', 'list', 'revoke']) {
    assert.doesNotMatch(help, new RegExp(`^- ${alias} \\[`, 'm'), alias);
  }
  assert.match(help, /experimental-only-unsupported/);
  assert.match(help, /Inputs:/);
  assert.match(help, /Effects:/);
  assert.match(help, /Confirmations:/);
});

test('every help command line matches its registered status', () => {
  const help = renderHelp();
  const seen = new Set<string>();
  for (const command of COMMANDS) {
    if (command.hidden === true) continue;
    if (seen.has(command.name)) continue;
    seen.add(command.name);
    const escaped = command.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(help, new RegExp(`^- ${escaped} \\[(${command.status})\\]$`, 'm'));
  }
});

test('exec is registered as an available managed catalog boundary', () => {
  const exec = COMMANDS.find((command) => command.name === 'exec -- <npm args>');
  assert.ok(exec);
  assert.equal(exec.status, 'available');
  assert.match(exec.effects, /no real npm process/i);
  assert.match(exec.confirmations, /catalog/i);
});

test('batch plan is registered as an available read-only planner', () => {
  const command = COMMANDS.find((candidate) => candidate.name === 'batch plan <manifest>');
  assert.ok(command);
  assert.equal(command.status, 'available');
  assert.match(command.inputs, /manifest path/i);
  assert.match(command.effects, /read-only|no .*registry/i);
  assert.match(command.confirmations, /none/i);
  assert.match(renderHelp(), /^- batch plan <manifest> \[available\]$/m);
});

test('doctor is registered as an available read-only inspection command', () => {
  const doctor = COMMANDS.find((command) => command.name === 'doctor');
  assert.ok(doctor);
  assert.equal(doctor.status, 'available');
  assert.match(doctor.effects, /read-only|none/i);
  assert.match(renderHelp(), /^- doctor \[available\]$/m);
});

test('command registry marks setup as an available local config writer', () => {
  const setup = COMMANDS.find((command) => command.name === 'setup');
  assert.ok(setup);
  assert.equal(setup.status, 'available');
  assert.equal(setup.inputs, 'configuration JSON string');
  assert.match(setup.effects, /local config write/i);
});

test('unknown command error is actionable and uses the usage-error exit code', () => {
  const rendered = renderUnknownCommand('frobnicate');
  assert.match(rendered, /UNKNOWN COMMAND/);
  assert.match(rendered, /frobnicate/);
  assert.match(rendered, /--help/);
  assert.equal(EXIT_CODES.usageError, 2);
});
