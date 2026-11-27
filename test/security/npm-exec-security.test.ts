// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  NPM_CHILD_ENV_ALLOWLIST,
  createActionConfirmation,
  runNpmExec,
  type NpmProcessRunner,
  type NpmProviderScopeFactory
} from '../../src/npm-exec.js';
import { createStrictNpmProcessRunner } from '../fakes/strict-npm-process-runner.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';

const CONFIRMATION = createActionConfirmation({
  action: 'publish',
  package: 'npm-passkey-publisher',
  account: 'open-source-publisher',
  registry: 'https://registry.npmjs.org/',
  effect: 'publish package version to public registry',
  destructiveness: 'destructive'
});

function assertNoSentinels(sinks: readonly string[]): void {
  const output = sinks.join('\n');
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    assert.ok(!output.includes(sentinel), `${label} sentinel reached a sink`);
  }
}

test('normalized secret-bearing argv forms are rejected before any process call', () => {
  const secretForms = [
    ['--password=placeholder', '--version'],
    ['--Password', '--version'],
    ['-token', '--version'],
    ['--auth-type=web', '--version'],
    ['--userconfig=/home/dev/.npmrc', '--version'],
    ['--password', 'secret-value', '--version']
  ];
  for (const args of secretForms) {
    const runner = createStrictNpmProcessRunner({ stdout: 'ok\n' });
    const result = runNpmExec({
      args,
      env: { PATH: '/usr/bin' },
      npmProcessRunner: runner.run
    });
    assert.equal(result.ok, false, args.join(' '));
    if (!result.ok) {
      assert.equal(result.exitCode, 3, args.join(' '));
      assert.match(result.error, /\[REDACTED\]|secret-bearing/i, args.join(' '));
      assertNoSentinels([result.error]);
    }
    assert.deepEqual(runner.calls, [], args.join(' '));
  }
});

test('benign flags carrying arbitrary sentinel values are rejected with redaction', () => {
  for (const args of [
    ['--registry', TEST_SENTINELS.openai],
    ['--tag=latest', TEST_SENTINELS.github]
  ]) {
    const runner = createStrictNpmProcessRunner();
    const result = runNpmExec({
      args,
      env: { PATH: '/usr/bin' },
      npmProcessRunner: runner.run
    });
    assert.equal(result.ok, false, args.join(' '));
    if (!result.ok) {
      assert.match(result.error, /\[REDACTED\]/, args.join(' '));
      assertNoSentinels([result.error]);
    }
    assert.deepEqual(runner.calls, [], args.join(' '));
  }
});

test('strict fake uses the production child env allowlist as the single source of truth', () => {
  const source = readFileSync(new URL('../fakes/strict-npm-process-runner.ts', import.meta.url), 'utf8');
  assert.match(source, /import\s*\{[^}]*NPM_CHILD_ENV_ALLOWLIST[^}]*\}\s*from\s*'..\/..\/src\/npm-exec\.js'/);
  assert.ok(!/const\s+ALLOWED_ENV_NAMES\s*=\s*new Set\(\[/.test(source));
  const runner = createStrictNpmProcessRunner({ stdout: 'ok\n' });
  const result = runNpmExec({
    args: ['--version'],
    env: Object.fromEntries(NPM_CHILD_ENV_ALLOWLIST.map((name) => [name, 'value'])),
    npmProcessRunner: runner.run
  });
  assert.equal(result.ok, true);
  assert.equal(runner.calls.length, 1);
});

test('child exit codes are normalized into the public result contract', () => {
  const cases = [
    { label: 'success', child: 0, ok: true, publicCode: 0 },
    { label: 'usage', child: 2, ok: false, publicCode: 2 },
    { label: 'policy', child: 3, ok: false, publicCode: 3 },
    { label: 'unresolved', child: 4, ok: false, publicCode: 4 },
    { label: 'operational', child: 9, ok: false, publicCode: 1 }
  ];
  for (const item of cases) {
    const runner: NpmProcessRunner = () => ({ stdout: 'child output', stderr: '', exitCode: item.child });
    const result = runNpmExec({
      args: ['--version'],
      env: { PATH: '/usr/bin' },
      npmProcessRunner: runner
    });
    assert.equal(result.ok, item.ok, item.label);
    assert.equal(result.exitCode, item.publicCode, item.label);
  }
});

test('secret-bearing npm argv is rejected before any process call', () => {
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    const runner = createStrictNpmProcessRunner({
      allowedArgv: [['view', sentinel, 'version']]
    });
    const result = runNpmExec({
      args: ['view', sentinel, 'version'],
      env: { PATH: '/usr/bin' },
      npmProcessRunner: runner.run
    });
    assert.equal(result.ok, false, label);
    if (!result.ok) {
      assert.equal(result.exitCode, 3, label);
      assert.match(result.error, /\[REDACTED\]/, label);
      assertNoSentinels([result.error]);
    }
    assert.deepEqual(runner.calls, [], label);
  }
});

test('secret-bearing child environment names and values are rejected before spawn', () => {
  const cases = [
    { label: 'npm config auth key', name: 'NPM_CONFIG__AUTH', value: 'placeholder' },
    { label: 'npm token name', name: 'NPM_TOKEN', value: 'placeholder' },
    { label: 'sentinel in allowlisted name', name: 'PATH', value: TEST_SENTINELS.aws }
  ];
  for (const item of cases) {
    const runner = createStrictNpmProcessRunner({
      allowedArgv: [['--version']],
      stdout: 'ok\n'
    });
    const result = runNpmExec({
      args: ['--version'],
      env: { PATH: '/usr/bin', [item.name]: item.value },
      npmProcessRunner: runner.run
    });
    assert.equal(result.ok, false, item.label);
    if (!result.ok) {
      assert.equal(result.exitCode, 3, item.label);
      assert.match(result.error, /\[REDACTED\]/, item.label);
      assertNoSentinels([result.error]);
    }
    assert.deepEqual(runner.calls, [], item.label);
  }
});

test('child env is built from the documented allowlist, never inherited wholesale', () => {
  const runner = createStrictNpmProcessRunner({
    allowedArgv: [['--version']],
    stdout: 'ok\n'
  });
  const result = runNpmExec({
    args: ['--version'],
    env: {
      PATH: '/usr/bin',
      HOME: '/home/dev',
      CI: 'true',
      TERM: 'xterm-256color',
      SYSTEMROOT: 'C:\\Windows'
    },
    npmProcessRunner: runner.run
  });

  assert.equal(result.ok, true);
  const call = runner.calls[0];
  assert.ok(call);
  assert.deepEqual(call.env, {
    PATH: '/usr/bin',
    HOME: '/home/dev',
    CI: 'true',
    TERM: 'xterm-256color',
    SYSTEMROOT: 'C:\\Windows'
  });
  assertNoSentinels([JSON.stringify(result), JSON.stringify(call)]);
});

test('strict fake rejects sentinel-bearing child stdio and adapter redacts the thrown error', () => {
  const runner = createStrictNpmProcessRunner({
    resultFor: () => ({ stdout: `npm ERR! ${TEST_SENTINELS.openai}`, stderr: '', exitCode: 0 })
  });
  const result = runNpmExec({
    args: ['--version'],
    env: { PATH: '/usr/bin' },
    npmProcessRunner: runner.run
  });

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, 1);
    assert.match(result.error, /\[REDACTED\]/);
    assertNoSentinels([JSON.stringify(result), result.error]);
  }
  assert.equal(runner.calls.length, 1);
});

test('runner stdout and stderr sentinels are redacted at the adapter boundary', () => {
  const runner: NpmProcessRunner = () => ({
    stdout: `npm notice ${TEST_SENTINELS.slack}`,
    stderr: `npm warn ${TEST_SENTINELS.jwt}`,
    exitCode: 0
  });
  const result = runNpmExec({
    args: ['--version'],
    env: { PATH: '/usr/bin' },
    npmProcessRunner: runner
  });

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.ok(result.stdout.some((line) => line.includes('[REDACTED]')));
    assert.ok(result.stderr.some((line) => line.includes('[REDACTED]')));
    assertNoSentinels([JSON.stringify(result)]);
  }
});

test('thrown runner error containing a sentinel is redacted', () => {
  const runner: NpmProcessRunner = () => {
    throw new Error(`child process failed with ${TEST_SENTINELS.github}`);
  };
  const result = runNpmExec({
    args: ['--version'],
    env: { PATH: '/usr/bin' },
    npmProcessRunner: runner
  });

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, 1);
    assert.match(result.error, /\[REDACTED\]/);
    assertNoSentinels([result.error, JSON.stringify(result)]);
  }
});

test('manual-only pass-through rejects secret-bearing argv before spawn', () => {
  const runner = createStrictNpmProcessRunner();
  const result = runNpmExec({
    mode: 'manual-only',
    args: ['publish', '--otp', TEST_SENTINELS.github],
    env: { PATH: '/usr/bin' },
    confirmation: CONFIRMATION,
    npmProcessRunner: runner.run
  });

  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.exitCode, 3);
  assert.deepEqual(runner.calls, []);
});

test('manual-only pass-through redacts child stdout and thrown runner errors', () => {
  const runner: NpmProcessRunner = () => ({
    stdout: `manual output ${TEST_SENTINELS.jwt}`,
    stderr: '',
    exitCode: 0
  });
  const passed = runNpmExec({
    mode: 'manual-only',
    args: ['publish', '--dry-run'],
    env: { PATH: '/usr/bin' },
    confirmation: CONFIRMATION,
    npmProcessRunner: runner
  });
  assert.equal(passed.ok, true);
  if (passed.ok) {
    assert.ok(passed.stdout.some((line) => line.includes('[REDACTED]')));
    assertNoSentinels([JSON.stringify(passed)]);
  }

  const thrown: NpmProcessRunner = () => {
    throw new Error(`npm failed with ${TEST_SENTINELS.openai}`);
  };
  const failed = runNpmExec({
    mode: 'manual-only',
    args: ['publish', '--dry-run'],
    env: { PATH: '/usr/bin' },
    confirmation: CONFIRMATION,
    npmProcessRunner: thrown
  });
  assert.equal(failed.ok, false);
  if (!failed.ok) {
    assert.equal(failed.exitCode, 1);
    assert.match(failed.error, /\[REDACTED\]/);
    assertNoSentinels([failed.error, JSON.stringify(failed)]);
  }
});

test('fake global npm config is unchanged and the boundary forbids config access', () => {
  const fakeGlobalConfig = Object.freeze({
    registry: 'https://registry.npmjs.org/',
    userconfig: '/home/dev/.npmrc'
  });
  const before = JSON.stringify(fakeGlobalConfig);
  const runner = createStrictNpmProcessRunner({ stdout: 'ok\n' });
  const result = runNpmExec({
    args: ['--version'],
    env: { PATH: '/usr/bin' },
    npmProcessRunner: runner.run
  });

  assert.equal(result.ok, true);
  assert.equal(JSON.stringify(fakeGlobalConfig), before);
  assert.deepEqual(runner.configCalls, []);
  const call = runner.calls[0];
  assert.ok(call);
  assert.equal(call.options.globalConfigAccess, 'none');
  assert.equal(call.options.configMutation, 'forbidden');
});

test('provider scope is disposed even when the runner throws', () => {
  let active = 0;
  let disposed = 0;
  const factory: NpmProviderScopeFactory = () => {
    active += 1;
    return {
      snapshot: {
        provider: 'none',
        challengeId: undefined,
        scopeToken: 'scope-throwing',
        disposed: false
      },
      dispose: () => {
        active -= 1;
        disposed += 1;
      }
    };
  };
  const runner: NpmProcessRunner = () => {
    throw new Error('runner failure');
  };
  const result = runNpmExec({
    args: ['--version'],
    env: { PATH: '/usr/bin' },
    npmProcessRunner: runner,
    providerScopeFactory: factory
  });

  assert.equal(result.ok, false);
  assert.equal(active, 0);
  assert.equal(disposed, 1);
});

test('source contains no real process, filesystem, env, or config mutation path', () => {
  const source = readFileSync(new URL('../../src/npm-exec.ts', import.meta.url), 'utf8');
  assert.ok(!source.includes('node:child_process'));
  assert.ok(!source.includes('node:fs'));
  assert.ok(!source.includes('process.env'));
  assert.ok(!/writeFile|appendFile|unlink|mkdir/.test(source));
});

test('zero sentinels across result, process calls, scope snapshots, and fake config', () => {
  const sentinel = TEST_SENTINELS.slack;
  const snapshots: string[] = [];
  const factory: NpmProviderScopeFactory = () => {
    const snapshot = {
      provider: 'none' as const,
      challengeId: undefined,
      scopeToken: 'scope-sentinel-check',
      disposed: false
    };
    snapshots.push(JSON.stringify(snapshot));
    return { snapshot, dispose: () => { snapshot.disposed = true; } };
  };
  const runner = createStrictNpmProcessRunner({
    resultFor: () => ({ stdout: `ok ${sentinel}`, stderr: '', exitCode: 0 })
  });
  const fakeConfig = Object.freeze({ registry: 'https://registry.npmjs.org/' });
  const result = runNpmExec({
    args: ['--version'],
    env: { PATH: '/usr/bin' },
    npmProcessRunner: runner.run,
    providerScopeFactory: factory
  });

  assertNoSentinels([
    JSON.stringify(result),
    JSON.stringify(runner.calls),
    snapshots.join('\n'),
    JSON.stringify(fakeConfig)
  ]);
});
