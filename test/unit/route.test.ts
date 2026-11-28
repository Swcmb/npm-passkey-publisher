// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { NO_SIDE_EFFECTS, routeCommand } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { createStrictNpmProcessRunner } from '../fakes/strict-npm-process-runner.js';

const HELP_ARGS = [[], ['--help'], ['-h'], ['help']];

for (const args of HELP_ARGS) {
  test(`routeCommand returns success for ${JSON.stringify(args)}`, () => {
    const result = routeCommand(args);
    assert.equal(result.exitCode, EXIT_CODES.success);
    assert.match(result.stdout, /Inputs:/);
    assert.match(result.stdout, /Effects:/);
    assert.match(result.stdout, /Confirmations:/);
    assert.equal(result.stderr, '');
  });
}

test('exec routes cataloged npm arguments through the managed boundary', () => {
  const runner = createStrictNpmProcessRunner({
    allowedArgv: [['--version']],
    stdout: 'npm 11.19.1\n'
  });
  const result = routeCommand(['exec', '--', '--version'], {
    ...NO_SIDE_EFFECTS,
    execInputs: {
      args: ['--version'],
      env: { PATH: '/usr/bin' },
      npmProcessRunner: runner.run
    }
  });
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /catalogEntryId=npm-version/);
  assert.match(result.stdout, /verification=mock-or-contract-only/);
  assert.match(result.stdout, /manualGate=PENDING/);
  assert.equal(runner.calls.length, 1);
  assert.deepEqual(runner.calls[0]?.args, ['--version']);
});

test('exec without injected inputs is a redacted usage error', () => {
  // The variadic shape still matches; the route fails closed when the edge did
  // not build a managed request.
  const result = routeCommand(['exec', '--', 'view', 'foo']);
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /EXEC USAGE ERROR/);
  assert.match(result.stderr, /Use --help/);
});

test('help after an unknown command does not force success', () => {
  const result = routeCommand(['frobnicate', 'help']);
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.match(result.stderr, /UNKNOWN COMMAND/);
});

test('known command with help option is help', () => {
  const result = routeCommand(['setup', '--help']);
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /Inputs:/);
});

test('unknown command is a usage error with an actionable sanitized message', () => {
  const result = routeCommand(['frobnicate']);
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.match(result.stderr, /UNKNOWN COMMAND/);
  assert.match(result.stderr, /--help/);
});

test('missing required argument is a usage error', () => {
  const result = routeCommand(['scan']);
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.match(result.stderr, /MISSING ARGUMENT/);
  assert.match(result.stderr, /scan <dir>/);
});

test('unexpected positional argument is a usage error', () => {
  const result = routeCommand(['doctor', 'extra']);
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.match(result.stderr, /UNEXPECTED ARGUMENT/);
});

test('policy block maps to exit code 3', () => {
  assert.equal(EXIT_CODES.policyBlock, 3);
});

test('operational failure maps to exit code 1', () => {
  assert.equal(EXIT_CODES.operationalFailure, 1);
});

test('a reported side effect maps to operational failure', () => {
  const result = routeCommand(['setup', '{}'], { ...NO_SIDE_EFFECTS, remoteWrites: 1 });
  assert.equal(result.exitCode, EXIT_CODES.operationalFailure);
  assert.match(result.stderr, /OPERATIONAL FAILURE/);
});

test('secret sentinel in argv is redacted from emitted error text', () => {
  const sentinel = 'ghp_abc123SECRETVALUE';
  const result = routeCommand([sentinel]);
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.ok(!result.stdout.includes(sentinel));
  assert.ok(!result.stderr.includes(sentinel));
  assert.match(result.stderr, /\[REDACTED\]/);
});

test('setup with an extra positional argument is a usage error without side effects or echo', () => {
  const json = JSON.stringify({ schemaVersion: 1 });
  const writes: Array<{ path: string; text: string }> = [];
  const result = routeCommand(['setup', json, 'extra'], {
    configPath: '/tmp/none/config.json',
    configWrite: (path, text) => {
      writes.push({ path, text });
    }
  });
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.match(result.stderr, /UNEXPECTED ARGUMENT: setup accepts exactly one inline JSON argument/);
  assert.equal(result.stdout, '');
  assert.ok(!result.stderr.includes('schemaVersion'));
  assert.deepEqual(writes, []);
});
