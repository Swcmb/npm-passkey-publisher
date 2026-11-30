// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Phase A contract tests for the `NPM_PASSKEY_REAL_EXEC` opt-in wiring.
 *
 * These stay hermetic: no node-pty child is launched. A local fake runner
 * records the call and accepts the 'real-pty' launcher descriptor so the
 * evidence-label path can be asserted. Real process execution is covered by
 * the opt-in integration test in test/integration/cli-real-exec.integration.test.ts.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { COMMANDS, routeCommand } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { createExecRouteContext } from '../../src/exec-edge.js';
import type { NpmProcessCall, NpmProcessResult, NpmProcessRunner } from '../../src/npm-exec.js';

interface RecordingRunner {
  calls: NpmProcessCall[];
  run: NpmProcessRunner;
}

function localRunner(stdout = '10.0.0\n'): RecordingRunner {
  const calls: NpmProcessCall[] = [];
  const run: NpmProcessRunner = (args, env, options) => {
    calls.push({ command: 'npm', args: [...args], env: { ...env }, options });
    const result: NpmProcessResult = { stdout, stderr: '', exitCode: 0 };
    return result;
  };
  return { calls, run };
}

test('realExec opt-in injects the real runner factory and labels evidence real-local-process', () => {
  const fake = localRunner('11.19.1\n');
  let factoryCalls = 0;
  const context = createExecRouteContext(
    ['exec', '--', '--version'],
    { PATH: '/usr/bin', HOME: '/home/dev', NPM_TOKEN: 'leak-me' },
    undefined,
    { realExec: true, realRunnerFactory: () => { factoryCalls += 1; return fake.run; } }
  );

  assert.equal(factoryCalls, 1);
  assert.equal(context.execInputs?.executionMode, 'real-local');
  assert.deepEqual(context.execInputs?.env, { PATH: '/usr/bin', HOME: '/home/dev' });
  assert.equal(context.calls, undefined, 'no recording stand-in in real mode');

  const result = routeCommand(['exec', '--', '--version'], context);
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /verification=real-local-process/);
  assert.match(result.stdout, /stdout: 11\.19\.1/);
  assert.match(result.stdout, /Real local npm process executed through the opt-in PTY runner/);
  assert.doesNotMatch(result.stdout, /no real npm process, registry write, or authenticated challenge/);
  assert.equal(fake.calls.length, 1);
  const call = fake.calls[0];
  assert.ok(call);
  assert.equal(call.options.launcher.kind, 'real-pty');
  assert.equal(call.options.launcher.verified, true);
  assert.deepEqual(call.options.brokerAutomation, {
    challengeInspection: false,
    providerSelection: false,
    authAutomation: false
  });
});

test('realExec still enforces catalog-only shapes before launching a real process', () => {
  const fake = localRunner();
  let factoryCalls = 0;
  const factory = (): NpmProcessRunner => { factoryCalls += 1; return fake.run; };
  for (const args of [['publish'], ['view', 'foo', 'dist-tags'], ['config', 'foo']] as const) {
    const context = createExecRouteContext(
      ['exec', '--', ...args],
      { PATH: '/usr/bin' },
      undefined,
      { realExec: true, realRunnerFactory: factory }
    );
    const result = routeCommand(['exec', '--', ...args], context);
    assert.equal(result.exitCode, EXIT_CODES.policyBlock, args.join(' '));
    assert.match(result.stderr, /NPM EXEC REJECTED/);
    assert.match(result.stderr, /npm command catalog version 2/);
  }
  assert.equal(factoryCalls, 3, 'factory is constructed but no forbidden argv ever reaches the runner');
  assert.equal(fake.calls.length, 0, 'no real process launched for unsupported shapes');
});

test('realExec does not weaken secret argv or env blocking', () => {
  const fake = localRunner();
  const factory = (): NpmProcessRunner => fake.run;
  const argvArgs = ['--version', '--otp', '123456'] as const;
  const secretArgv = createExecRouteContext(
    ['exec', '--', ...argvArgs],
    { PATH: '/usr/bin' },
    undefined,
    { realExec: true, realRunnerFactory: factory }
  );
  const argvResult = routeCommand(['exec', '--', ...argvArgs], secretArgv);
  assert.equal(argvResult.exitCode, EXIT_CODES.policyBlock);
  assert.match(argvResult.stderr, /secret-bearing argv/);
  assert.doesNotMatch(argvResult.stderr, /123456/);

  // The edge filters non-allowlisted env names before the boundary, so a
  // secret env must be injected directly at the boundary to prove fail-closed.
  const envResult = routeCommand(['exec', '--', '--version'], {
    execInputs: {
      args: ['--version'],
      env: { PATH: '/usr/bin', NPM_CONFIG_REGISTRY: 'https://example.invalid/' },
      npmProcessRunner: fake.run,
      executionMode: 'real-local'
    }
  });
  assert.equal(envResult.exitCode, EXIT_CODES.policyBlock);
  assert.match(envResult.stderr, /secret-bearing child environment/);
  assert.equal(fake.calls.length, 0);
});

test('default path without realExec remains the recording stand-in', () => {
  const context = createExecRouteContext(['exec', '--', '--version'], { PATH: '/usr/bin' });
  assert.equal(context.execInputs?.executionMode, 'recorded');
  assert.ok(Array.isArray(context.calls));
  const result = routeCommand(['exec', '--', '--version'], context);
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /verification=mock-or-contract-only/);
  assert.match(result.stdout, /mock npm exec boundary: no real process was launched/);
});

test('help documents the realExec opt-in without claiming Registry authentication', () => {
  const exec = COMMANDS.find((command) => command.name === 'exec -- <npm args>');
  assert.ok(exec);
  assert.match(exec.effects, /NPM_PASSKEY_REAL_EXEC=1/);
  assert.match(exec.effects, /real local npm process/i);
  assert.match(exec.effects, /Never a Registry-authenticated operation/i);
  assert.match(exec.confirmations, /supported read-only shapes/i);
  assert.match(exec.confirmations, /not exposed on the public CLI/i);
});
