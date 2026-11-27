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
    'stage list', 'inspect', 'approve', 'reject',
    'trust apply', 'list', 'verify', 'revoke', 'workflow generate',
    'token', 'package', 'profile'
  ]) {
    assert.match(help, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  assert.match(help, /available|planned|unsupported/i);
  assert.match(help, /Inputs:/);
  assert.match(help, /Effects:/);
  assert.match(help, /Confirmations:/);
});

test('command registry marks planned commands as unsupported and describes no side effects', () => {
  assert.ok(COMMANDS.length > 0);
  const setup = COMMANDS.find((command) => command.name === 'setup');
  assert.ok(setup);
  assert.equal(setup.status, 'planned');
  assert.match(setup.effects, /no|none/i);
});

test('unknown command error is actionable and uses the usage-error exit code', () => {
  const rendered = renderUnknownCommand('frobnicate');
  assert.match(rendered, /UNKNOWN COMMAND/);
  assert.match(rendered, /frobnicate/);
  assert.match(rendered, /--help/);
  assert.equal(EXIT_CODES.usageError, 2);
});
