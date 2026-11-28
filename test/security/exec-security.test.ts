// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { routeCommand } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { createExecRouteContext } from '../../src/exec-edge.js';
import { createStrictNpmProcessRunner } from '../fakes/strict-npm-process-runner.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';

function assertNoSentinels(sinks: readonly string[]): void {
  const output = sinks.join('\n');
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    assert.ok(!output.includes(sentinel), `${label} sentinel reached a sink`);
  }
}

test('secret-bearing argv is rejected with redaction before any process call', () => {
  const cases = [
    ['--password=' + TEST_SENTINELS.openai, '--version'],
    ['view', TEST_SENTINELS.github, 'version']
  ] as const;

  for (const argv of cases) {
    const runner = createStrictNpmProcessRunner();
    const result = routeCommand(['exec', '--', ...argv], {
      execInputs: {
        args: [...argv],
        env: { PATH: '/usr/bin' },
        npmProcessRunner: runner.run
      }
    });
    assert.equal(result.exitCode, EXIT_CODES.policyBlock, argv.join(' '));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /\[REDACTED\]/);
    assertNoSentinels([result.stdout, result.stderr, JSON.stringify(result)]);
    assert.deepEqual(runner.calls, [], argv.join(' '));
  }
});

test('sentinel-bearing child stdio is redacted in the rendered route output', () => {
  const runner = createStrictNpmProcessRunner({
    allowedArgv: [['--version']],
    forbidden: [],
    resultFor: () => ({
      stdout: `npm notice ${TEST_SENTINELS.slack}`,
      stderr: `npm warn ${TEST_SENTINELS.jwt}`,
      exitCode: 0
    })
  });
  const result = routeCommand(['exec', '--', '--version'], {
    execInputs: {
      args: ['--version'],
      env: { PATH: '/usr/bin' },
      npmProcessRunner: runner.run
    }
  });

  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /\[REDACTED\]/);
  assertNoSentinels([result.stdout, result.stderr, JSON.stringify(result)]);
  assert.equal(runner.calls.length, 1);
});

test('non-allowlisted child env is rejected before the runner', () => {
  const runner = createStrictNpmProcessRunner({ allowedArgv: [['--version']] });
  const result = routeCommand(['exec', '--', '--version'], {
    execInputs: {
      args: ['--version'],
      env: { PATH: '/usr/bin', NPM_TOKEN: TEST_SENTINELS.github },
      npmProcessRunner: runner.run
    }
  });

  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /\[REDACTED\]/);
  assertNoSentinels([result.stdout, result.stderr, JSON.stringify(result)]);
  assert.deepEqual(runner.calls, []);
});

test('exec edge never forwards secret-bearing or non-allowlisted env names', () => {
  const context = createExecRouteContext(
    ['exec', '--', '--version'],
    {
      PATH: '/usr/bin',
      NPM_TOKEN: TEST_SENTINELS.openai,
      NPM_CONFIG__AUTH: TEST_SENTINELS.github,
      GH_TOKEN: TEST_SENTINELS.google,
      HOME: '/home/dev'
    }
  );
  assert.ok(context.execInputs);
  assert.deepEqual(context.execInputs.env, { PATH: '/usr/bin', HOME: '/home/dev' });
  assertNoSentinels([JSON.stringify(context.execInputs.env)]);
});

test('an injected strict spy proves an unlisted shape never reaches the process boundary', () => {
  const runner = createStrictNpmProcessRunner();
  const context = createExecRouteContext(['exec', '--', 'publish'], { PATH: '/usr/bin' }, runner.run);
  const result = routeCommand(['exec', '--', 'publish'], context);

  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assertNoSentinels([result.stdout, result.stderr, JSON.stringify(result)]);
  assert.deepEqual(runner.calls, []);
});

test('exec edge and routing source contain no real process, network, or write boundary', () => {
  const source = [
    readFileSync(new URL('../../src/exec-edge.ts', import.meta.url), 'utf8'),
    readFileSync(new URL('../../src/commands.ts', import.meta.url), 'utf8')
  ].join('\n');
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
    assert.ok(!source.includes(forbidden), `unexpected side-effect boundary: ${forbidden}`);
  }
});
