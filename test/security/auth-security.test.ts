// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  inspectAuthChallenge,
  listAuthProviders,
  renderAuthInventory,
  renderAuthSelfTest,
  runAuthSelfTest
} from '../../src/auth.js';
import { createAuthRouteContext } from '../../src/auth-edge.js';
import { routeCommand, type RouteContext } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';
import { createStrictAuthProbe } from '../fakes/strict-auth-probe.js';

const EVIDENCE = Object.freeze({
  source: 'security-auth-test',
  observedAt: '2026-11-27T17:40:00.000Z',
  signals: Object.freeze(['self-test'])
});

function assertNoSentinels(value: string): void {
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    assert.ok(!value.includes(sentinel), `${label} sentinel leaked`);
  }
}

function strictRouteContext(calls: string[]): RouteContext {
  const record = (label: string): never => {
    calls.push(label);
    throw new Error(`unexpected external call: ${label}`);
  };
  return {
    ...createAuthRouteContext(),
    spawn: (...args: unknown[]) => record(`spawn:${JSON.stringify(args)}`),
    registry: {
      publish: (...args: unknown[]) => record(`registry.publish:${JSON.stringify(args)}`),
      write: (...args: unknown[]) => record(`registry.write:${JSON.stringify(args)}`)
    }
  };
}

test('security: auth list output never contains secret sentinels', () => {
  const inventory = listAuthProviders();
  const output = renderAuthInventory(inventory);
  assertNoSentinels(output);
  assertNoSentinels(JSON.stringify(inventory));
  assert.equal(inventory.secretValuesRead, 0);
  assert.equal(inventory.remoteCalls, 0);
  assert.equal(inventory.childProcesses, 0);
});

test('security: auth test never echoes prompt or env secrets', () => {
  for (const sentinel of Object.values(TEST_SENTINELS)) {
    const probe = createStrictAuthProbe({
      securePromptValue: sentinel,
      env: Object.freeze({ NPM_TOKEN: sentinel })
    });
    const report = runAuthSelfTest(probe.deps);
    const output = renderAuthSelfTest(report);
    assertNoSentinels(output);
    assertNoSentinels(JSON.stringify(report));
  }
});

test('security: unknown challenge performs zero credential, process, or remote calls', () => {
  const probe = createStrictAuthProbe();
  const outcome = inspectAuthChallenge({ kind: 'unknown', evidence: EVIDENCE }, probe.deps);
  assert.equal(outcome.decision, 'needs-user-action');
  assert.equal(outcome.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(outcome.provider, 'none');
  assert.equal(outcome.writes, 0);
  assert.deepEqual(probe.nonScopeCalls(), []);
});

test('security: auth routes use injected boundaries with zero spawn and zero registry writes', () => {
  for (const args of [['auth', 'list'], ['auth', 'test']] as const) {
    const calls: string[] = [];
    const result = routeCommand([...args], strictRouteContext(calls));
    assert.equal(result.exitCode, EXIT_CODES.success, result.stderr);
    assertNoSentinels(result.stdout + result.stderr);
    assert.deepEqual(calls, []);
    assert.equal((strictRouteContext(calls).childProcessesStarted ?? 0), 0);
  }
});

test('security: auth source contains no process, network, filesystem, or secret-read path', () => {
  const source = [
    readFileSync(new URL('../../src/auth.ts', import.meta.url), 'utf8'),
    readFileSync(new URL('../../src/auth-edge.ts', import.meta.url), 'utf8')
  ].join('\n');
  for (const forbidden of [
    /node:child_process/, /node:http/, /node:fs/,
    /spawn\(/, /execFile\(/, /fetch\(/, /writeFile/, /process\.env/, /readFile/
  ]) {
    assert.doesNotMatch(source, forbidden, String(forbidden));
  }
});
