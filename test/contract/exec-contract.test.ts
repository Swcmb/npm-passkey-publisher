// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { COMMANDS, NO_SIDE_EFFECTS, renderHelp, routeCommand } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { createExecRouteContext, parseExecArgs } from '../../src/exec-edge.js';
import { createActionConfirmation, type NpmExecRequest } from '../../src/npm-exec.js';
import { createStrictNpmProcessRunner } from '../fakes/strict-npm-process-runner.js';

function managedRequest(args: readonly string[], runner = createStrictNpmProcessRunner()): NpmExecRequest {
  return {
    args: [...args],
    env: { PATH: '/usr/bin', HOME: '/home/dev' },
    npmProcessRunner: runner.run
  };
}

test('exec routes a cataloged version shape with truthful output and no side effects', () => {
  const runner = createStrictNpmProcessRunner({
    allowedArgv: [['--version']],
    stdout: 'npm 11.19.1\n'
  });
  const result = routeCommand(['exec', '--', '--version'], {
    ...NO_SIDE_EFFECTS,
    execInputs: managedRequest(['--version'], runner)
  });

  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /catalogEntryId=npm-version/);
  assert.match(result.stdout, /stdout: npm 11\.19\.1/);
  assert.match(result.stdout, /verification=mock-or-contract-only/);
  assert.match(result.stdout, /manualGate=PENDING/);
  assert.match(result.stdout, /no real npm process, registry write, or authenticated challenge/);
  assert.ok(!result.stdout.includes('--version\n'));
  assert.equal(runner.calls.length, 1);
  const call = runner.calls[0];
  assert.ok(call);
  assert.deepEqual(call.args, ['--version']);
  assert.deepEqual(call.env, { PATH: '/usr/bin', HOME: '/home/dev' });
  assert.equal(call.options.globalConfigAccess, 'none');
  assert.equal(call.options.configMutation, 'forbidden');
  assert.equal(call.options.manualOnly, false);
  assert.deepEqual(call.options.brokerAutomation, {
    challengeInspection: false,
    providerSelection: false,
    authAutomation: false
  });
  assert.equal(call.options.providerScope.provider, 'none');
  assert.equal(call.options.launcher.kind, 'pty-stub');
  assert.equal(call.options.launcher.verified, false);
});

test('exec rejects unlisted and unsupported catalog shapes before the runner', () => {
  for (const args of [['publish'], ['view', 'foo', 'dist-tags']] as const) {
    const runner = createStrictNpmProcessRunner();
    const result = routeCommand(['exec', '--', ...args], {
      execInputs: managedRequest(args, runner)
    });
    assert.equal(result.exitCode, EXIT_CODES.policyBlock, args.join(' '));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /NPM EXEC REJECTED/);
    assert.match(result.stderr, /npm command catalog version 2/);
    assert.deepEqual(runner.calls, [], args.join(' '));
  }
});

test('exec missing injected inputs is a usage error that does not echo argv', () => {
  const result = routeCommand(['exec', '--', 'view', 'foo'], NO_SIDE_EFFECTS);
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /EXEC USAGE ERROR/);
  assert.ok(!result.stderr.includes('view foo'));
});

test('exec -- without npm arguments is a parse-level usage error', () => {
  assert.throws(() => parseExecArgs(['exec']), /EXEC USAGE ERROR/);
  assert.throws(() => parseExecArgs(['exec', '--']), /EXEC USAGE ERROR/);
  assert.throws(() => parseExecArgs(['exec', 'view', 'foo']), /EXEC USAGE ERROR/);
  assert.deepEqual(parseExecArgs(['exec', '--', '--version']), ['--version']);
  assert.deepEqual(parseExecArgs(['exec', '--', 'view', 'foo', 'version']), ['view', 'foo', 'version']);
});

test('exec edge builds an allowlisted child env and records a stand-in call', () => {
  const context = createExecRouteContext(
    ['exec', '--', '--version'],
    { PATH: '/usr/bin', HOME: '/home/dev', NPM_TOKEN: 'not-passed-through', NPM_CONFIG_REGISTRY: 'https://example.invalid/' }
  );
  assert.ok(context.execInputs);
  assert.deepEqual(context.execInputs.args, ['--version']);
  assert.deepEqual(context.execInputs.env, { PATH: '/usr/bin', HOME: '/home/dev' });
  assert.equal(context.execInputs.mode, undefined);
  assert.equal(context.execInputs.provider, undefined);
  assert.equal(context.execInputs.challenge, undefined);
  assert.equal(context.execInputs.confirmation, undefined);

  const result = routeCommand(['exec', '--', '--version'], context);
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /mock npm exec boundary: no real process was launched/);
  assert.equal(context.calls?.length, 1);
  assert.deepEqual(context.calls?.[0]?.args, ['--version']);
  assert.deepEqual(context.calls?.[0]?.env, { PATH: '/usr/bin', HOME: '/home/dev' });
});

test('manual-only pass-through is programmatic, explicitly confirmed, and disclosed', () => {
  const args = ['publish', '--dry-run'];
  const confirmation = createActionConfirmation({
    action: 'publish',
    package: 'npm-passkey-publisher',
    account: 'open-source-publisher',
    registry: 'https://registry.npmjs.org/',
    effect: 'dry-run of a public registry publish',
    destructiveness: 'destructive'
  });
  const runner = createStrictNpmProcessRunner({
    allowedArgv: [args],
    stdout: 'dry-run ok\n'
  });
  const passed = routeCommand(['exec', '--', ...args], {
    execInputs: {
      ...managedRequest(args, runner),
      mode: 'manual-only',
      confirmation
    }
  });

  assert.equal(passed.exitCode, EXIT_CODES.success);
  assert.match(passed.stdout, /manualGate=PENDING/);
  assert.match(passed.stdout, /user-owned npm config/i);
  assert.match(passed.stdout, /no broker\/provider automation/i);
  assert.equal(runner.calls.length, 1);
  const call = runner.calls[0];
  assert.ok(call);
  assert.equal(call.options.manualOnly, true);
  assert.deepEqual(call.options.brokerAutomation, {
    challengeInspection: false,
    providerSelection: false,
    authAutomation: false
  });

  const missingRunner = createStrictNpmProcessRunner();
  const missing = routeCommand(['exec', '--', ...args], {
    execInputs: { ...managedRequest(args, missingRunner), mode: 'manual-only' }
  });
  assert.equal(missing.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /NEEDS_USER_ACTION/);
  assert.deepEqual(missingRunner.calls, []);
});

test('help documents exec as an available managed catalog boundary', () => {
  const help = renderHelp();
  assert.match(help, /^- exec -- <npm args> \[available\]$/m);
  const exec = COMMANDS.find((command) => command.name === 'exec -- <npm args>');
  assert.ok(exec);
  assert.equal(exec.status, 'available');
  assert.match(exec.inputs, /catalog/i);
  assert.match(exec.effects, /no real npm process/i);
  assert.match(exec.confirmations, /not exposed on the public CLI/i);
});
