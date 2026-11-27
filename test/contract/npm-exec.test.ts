// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  NPM_CHILD_ENV_ALLOWLIST,
  NPM_COMMAND_CATALOG,
  NPM_COMMAND_CATALOG_VERSION,
  createActionConfirmation,
  runNpmExec,
  type NpmActionConfirmation,
  type NpmActionConfirmationFields,
  type NpmExecRequest,
  type NpmProviderScopeFactory,
  type NpmProviderScopeSnapshot
} from '../../src/npm-exec.js';
import { createStrictNpmProcessRunner } from '../fakes/strict-npm-process-runner.js';

function request(overrides: Partial<NpmExecRequest> = {}): NpmExecRequest {
  const runner = createStrictNpmProcessRunner({ stdout: 'npm 11.19.1\n' });
  return {
    args: ['--version'],
    env: { PATH: '/usr/bin', HOME: '/home/dev' },
    npmProcessRunner: runner.run,
    ...overrides
  };
}

const CONFIRMATION_FIELDS: NpmActionConfirmationFields = {
  action: 'publish',
  package: 'npm-passkey-publisher',
  account: 'open-source-publisher',
  registry: 'https://registry.npmjs.org/',
  effect: 'publish package version to public registry',
  destructiveness: 'destructive'
};

const DESTRUCTIVE_CONFIRMATION: NpmActionConfirmation = createActionConfirmation(CONFIRMATION_FIELDS);

test('versioned npm catalog exposes per-entry policy metadata', () => {
  assert.equal(NPM_COMMAND_CATALOG_VERSION, 2);
  assert.ok(NPM_COMMAND_CATALOG.length >= 3);
  for (const entry of NPM_COMMAND_CATALOG) {
    assert.ok(entry.id);
    assert.ok(entry.family);
    assert.ok(entry.shapes.length > 0);
    assert.ok(['none', 'native-session', 'native-oidc', 'user'].includes(entry.auth));
    assert.ok(['read-only', 'state-changing', 'destructive'].includes(entry.riskClass));
    assert.equal(typeof entry.batchable, 'boolean');
    assert.equal(typeof entry.oidcEligible, 'boolean');
    assert.match(entry.upstreamSourceRef, /npm CLI/);
    assert.match(entry.upstreamSourceRef, /\(npm 11\.19\.1 docs\) https:\/\/docs\.npmjs\.com\/cli\/v11\/commands\/[a-z0-9-]+$/);
    assert.ok(['supported', 'unsupported'].includes(entry.status));
    assert.ok(['contract-tested', 'not-applicable-unsupported'].includes(entry.contractTestStatus));
    if (entry.status === 'supported') {
      assert.equal(entry.contractTestStatus, 'contract-tested');
    } else {
      assert.equal(entry.contractTestStatus, 'not-applicable-unsupported');
    }
  }
  assert.ok(NPM_CHILD_ENV_ALLOWLIST.includes('PATH'));
  assert.ok(!NPM_CHILD_ENV_ALLOWLIST.some((name) => /TOKEN|SECRET|PASSWORD|NPM_CONFIG/i.test(name)));
});

test('cataloged version shape runs through the strict process boundary', () => {
  const runner = createStrictNpmProcessRunner({
    allowedArgv: [['--version']],
    stdout: 'npm 11.19.1\n'
  });
  const result = runNpmExec(request({
    env: { PATH: '/usr/bin', HOME: '/home/dev', TERM: 'xterm-256color' },
    npmProcessRunner: runner.run
  }));

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.exitCode, 0);
    assert.equal(result.catalogEntryId, 'npm-version');
    assert.deepEqual(result.stdout, ['npm 11.19.1']);
    assert.equal(result.verification, 'mock-or-contract-only');
    assert.equal(result.manualGate, 'PENDING');
  }
  assert.equal(runner.calls.length, 1);
  const call = runner.calls[0];
  assert.ok(call);
  assert.equal(call.command, 'npm');
  assert.deepEqual(call.args, ['--version']);
  assert.deepEqual(call.env, { PATH: '/usr/bin', HOME: '/home/dev', TERM: 'xterm-256color' });
  assert.equal(call.options.globalConfigAccess, 'none');
  assert.equal(call.options.configMutation, 'forbidden');
  assert.equal(call.options.launcher.kind, 'pty-stub');
  assert.equal(call.options.launcher.verified, false);
});

test('unlisted npm command is policy-blocked before any process boundary call', () => {
  const runner = createStrictNpmProcessRunner();
  const result = runNpmExec(request({
    args: ['publish', '--dry-run'],
    npmProcessRunner: runner.run
  }));

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, 3);
    assert.match(result.error, /unlisted|CATALOG/i);
  }
  assert.deepEqual(runner.calls, []);
});

test('cataloged registry-read shape accepts valid package names and rejects other shapes', () => {
  const runner = createStrictNpmProcessRunner({
    allowedArgv: [['view', '@scope/pkg', 'version']],
    stdout: '1.2.3\n'
  });
  const good = runNpmExec(request({
    args: ['view', '@scope/pkg', 'version'],
    npmProcessRunner: runner.run
  }));
  assert.equal(good.ok, true);
  if (good.ok) assert.equal(good.catalogEntryId, 'npm-view-version');

  const badRunner = createStrictNpmProcessRunner();
  const bad = runNpmExec(request({
    args: ['view', '@scope/pkg', 'dist-tags'],
    npmProcessRunner: badRunner.run
  }));
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.equal(bad.exitCode, 3);
  assert.deepEqual(badRunner.calls, []);
});

test('manual-only pass-through requires an exact per-action confirmation', () => {
  const runner = createStrictNpmProcessRunner({
    allowedArgv: [['publish', '--dry-run']],
    stdout: 'dry-run ok\n'
  });
  const result = runNpmExec(request({
    mode: 'manual-only',
    args: ['publish', '--dry-run'],
    confirmation: DESTRUCTIVE_CONFIRMATION,
    npmProcessRunner: runner.run
  }));

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.catalogEntryId, undefined);
    assert.match(result.note, /user-owned npm config/i);
    assert.equal(result.manualGate, 'PENDING');
  }
  assert.equal(runner.calls.length, 1);
  const call = runner.calls[0];
  assert.ok(call);
  assert.equal(call.options.manualOnly, true);
  assert.deepEqual(call.options.brokerAutomation, {
    challengeInspection: false,
    providerSelection: false,
    authAutomation: false
  });
  assert.equal(call.options.providerScope.provider, 'none');
  assert.ok(!JSON.stringify(call).includes(DESTRUCTIVE_CONFIRMATION.token));
});

test('manual-only pass-through rejects missing or mismatched action confirmation', () => {
  const missing = createStrictNpmProcessRunner({
    allowedArgv: [['publish', '--dry-run']],
    stdout: 'dry-run ok\n'
  });
  const missingResult = runNpmExec(request({
    mode: 'manual-only',
    args: ['publish', '--dry-run'],
    npmProcessRunner: missing.run
  }));
  assert.equal(missingResult.ok, false);
  if (!missingResult.ok) {
    assert.ok([3, 4].includes(missingResult.exitCode));
    assert.match(missingResult.error, /confirmation/i);
  }
  assert.deepEqual(missing.calls, []);

  const mismatches: NpmActionConfirmation[] = [
    { ...DESTRUCTIVE_CONFIRMATION, package: 'other-package' },
    { ...DESTRUCTIVE_CONFIRMATION, action: 'unpublish' },
    { ...DESTRUCTIVE_CONFIRMATION, token: 'different-token' },
    { ...DESTRUCTIVE_CONFIRMATION, registry: 'https://registry.example.invalid/' },
    { ...DESTRUCTIVE_CONFIRMATION, destructiveness: 'non-destructive' },
    { ...DESTRUCTIVE_CONFIRMATION, effect: 'delete package version' },
    { ...DESTRUCTIVE_CONFIRMATION, account: 'other-account' }
  ];
  for (const mismatch of mismatches) {
    const runner = createStrictNpmProcessRunner({
      allowedArgv: [['publish', '--dry-run']],
      stdout: 'dry-run ok\n'
    });
    const result = runNpmExec(request({
      mode: 'manual-only',
      args: ['publish', '--dry-run'],
      confirmation: mismatch,
      npmProcessRunner: runner.run
    }));
    assert.equal(result.ok, false, mismatch.token);
    if (!result.ok) assert.ok([3, 4].includes(result.exitCode));
    assert.deepEqual(runner.calls, [], mismatch.token);
  }

  const managed = createStrictNpmProcessRunner({
    allowedArgv: [['--version']],
    stdout: 'npm 11.19.1\n'
  });
  const managedResult = runNpmExec(request({
    args: ['--version'],
    confirmation: DESTRUCTIVE_CONFIRMATION,
    npmProcessRunner: managed.run
  }));
  assert.equal(managedResult.ok, true);
  assert.equal(managed.calls.length, 1);
});

test('provider selection and challenge input are rejected before any process call', () => {
  const cases: Array<{ label: string; overrides: Partial<NpmExecRequest> }> = [
    { label: 'managed provider', overrides: { provider: 'passkey' } },
    { label: 'managed challenge', overrides: { challenge: { kind: 'passkey' } } },
    { label: 'manual provider', overrides: { mode: 'manual-only', provider: 'external' } },
    { label: 'manual challenge', overrides: { mode: 'manual-only', challenge: { kind: 'external' } } }
  ];
  for (const item of cases) {
    const runner = createStrictNpmProcessRunner({
      allowedArgv: [['--version']],
      stdout: 'ok\n'
    });
    const result = runNpmExec(request({ ...item.overrides, npmProcessRunner: runner.run }));
    assert.equal(result.ok, false, item.label);
    if (!result.ok) assert.equal(result.exitCode, 3, item.label);
    assert.deepEqual(runner.calls, [], item.label);
  }
});

test('none and native-session challenges use documented safe paths', () => {
  for (const kind of ['none', 'native-session'] as const) {
    const runner = createStrictNpmProcessRunner({
      allowedArgv: [['whoami']],
      stdout: 'npm-user\n'
    });
    const result = runNpmExec(request({
      args: ['whoami'],
      challenge: { kind },
      npmProcessRunner: runner.run
    }));
    assert.equal(result.ok, true, kind);
    if (result.ok) assert.equal(result.catalogEntryId, 'npm-whoami', kind);
    assert.equal(runner.calls.length, 1, kind);
    const call = runner.calls[0];
    assert.ok(call);
    assert.equal(call.options.brokerAutomation.challengeInspection, false, kind);
    assert.equal(call.options.brokerAutomation.providerSelection, false, kind);
    assert.equal(call.options.brokerAutomation.authAutomation, false, kind);
  }
});

test('unknown challenge fails closed and never silently falls back to manual-only', () => {
  const runner = createStrictNpmProcessRunner({ stdout: 'ok\n' });
  const result = runNpmExec(request({
    challenge: { kind: 'unrecognized-challenge-family' },
    npmProcessRunner: runner.run
  }));

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, 3);
    assert.match(result.error, /manual fallback/i);
  }
  assert.deepEqual(runner.calls, []);
});

test('provider scope is per-child and disposed without leaking to the next call', () => {
  const created: NpmProviderScopeSnapshot[] = [];
  let active = 0;
  let disposed = 0;
  const factory: NpmProviderScopeFactory = () => {
    active += 1;
    const snapshot: NpmProviderScopeSnapshot = {
      provider: 'none',
      challengeId: undefined,
      scopeToken: `scope-${created.length + 1}`,
      disposed: false
    };
    created.push(snapshot);
    return {
      snapshot,
      dispose: () => {
        active -= 1;
        disposed += 1;
        snapshot.disposed = true;
      }
    };
  };

  const first = runNpmExec(request({ providerScopeFactory: factory }));
  const second = runNpmExec(request({ providerScopeFactory: factory }));
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  if (!first.ok || !second.ok) return;

  assert.equal(created.length, 2);
  assert.equal(active, 0);
  assert.equal(disposed, 2);
  assert.notEqual(first.providerScope.scopeToken, second.providerScope.scopeToken);
  assert.equal(first.providerScope.disposed, true);
  assert.equal(second.providerScope.disposed, true);
  assert.equal(first.providerScope.provider, 'none');
  assert.equal(second.providerScope.provider, 'none');
});
