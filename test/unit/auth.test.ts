// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTH_PROVIDER_DIRECTORY,
  AUTH_SELF_TEST_CASES,
  inspectAuthChallenge,
  listAuthProviders,
  renderAuthInventory,
  renderAuthSelfTest,
  runAuthSelfTest
} from '../../src/auth.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { createStrictAuthProbe } from '../fakes/strict-auth-probe.js';

const EXPECTED_TYPES = ['passkey', 'totp', 'session', 'password', 'manual', 'oidc'] as const;

const UNKNOWN_EVIDENCE = Object.freeze({
  source: 'unit-auth-test',
  observedAt: '2026-11-27T17:40:00.000Z',
  signals: Object.freeze(['self-test'])
});

test('auth provider inventory lists every provider type without secrets', () => {
  const inventory = listAuthProviders();
  const types = inventory.providers.map((entry) => entry.type);
  assert.deepEqual(types, [...EXPECTED_TYPES]);
  assert.equal(inventory.schemaVersion, 1);
  assert.equal(inventory.secretValuesRead, 0);
  assert.equal(inventory.remoteCalls, 0);
  assert.equal(inventory.childProcesses, 0);
  assert.equal(inventory.realChallengeGate, 'PENDING');
  assert.ok(Object.isFrozen(AUTH_PROVIDER_DIRECTORY));

  for (const entry of inventory.providers) {
    assert.ok(entry.challengeKind.length > 0, `${entry.type} has no challenge kind`);
    assert.ok(entry.gate.length > 0, `${entry.type} has no gate label`);
    assert.ok(entry.summary.length > 0, `${entry.type} has no summary`);
  }

  const serialized = JSON.stringify(inventory) + renderAuthInventory(inventory);
  for (const forbidden of ['password=', 'token=', 'secret=', 'credential=', 'sk-', 'ghp_', 'AKIA']) {
    assert.doesNotMatch(serialized, new RegExp(forbidden, 'i'), forbidden);
  }
});

test('rendered auth inventory discloses the manual gate and zero side effects', () => {
  const output = renderAuthInventory(listAuthProviders());
  assert.match(output, /^AUTH PROVIDER INVENTORY:/m);
  assert.match(output, /secretsRead=0 remoteCalls=0 childProcesses=0/);
  assert.match(output, /realChallengeGate=PENDING/);
  assert.match(output, /explicit user-started manual gate/);
  for (const type of EXPECTED_TYPES) {
    assert.match(output, new RegExp(`- ${type}:`));
  }
});

test('auth self-test covers TOTP, WebAuthn, session, and unknown classifiers', () => {
  const names = AUTH_SELF_TEST_CASES.map((item) => item.name);
  assert.deepEqual(names, ['session', 'totp', 'webauthn', 'unknown']);

  const report = runAuthSelfTest();
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.mode, 'local-classifier-only');
  assert.equal(report.ok, true);
  assert.equal(report.checks.length, 4);
  assert.equal(report.realChallengeGate, 'PENDING');
  assert.equal(report.secretValuesRead, 0);
  assert.equal(report.remoteCalls, 0);
  assert.equal(report.childProcesses, 0);

  const byName = new Map(report.checks.map((check) => [check.name, check]));
  assert.equal(byName.get('session')?.kind, 'existing-session');
  assert.equal(byName.get('session')?.decision, 'reuse-existing-session');
  assert.equal(byName.get('session')?.exitCode, EXIT_CODES.success);
  assert.equal(byName.get('totp')?.kind, 'totp');
  assert.equal(byName.get('totp')?.decision, 'use-totp');
  assert.equal(byName.get('totp')?.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(byName.get('webauthn')?.kind, 'webauthn-passkey');
  assert.equal(byName.get('webauthn')?.decision, 'needs-user-action');
  assert.equal(byName.get('webauthn')?.provider, 'passkey');
  assert.equal(byName.get('webauthn')?.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(byName.get('unknown')?.kind, 'unknown');
  assert.equal(byName.get('unknown')?.decision, 'needs-user-action');
  assert.equal(byName.get('unknown')?.provider, 'none');
  assert.equal(byName.get('unknown')?.exitCode, EXIT_CODES.userActionRequired);
  for (const check of report.checks) {
    assert.equal(check.writes, 0, check.name);
    assert.equal(check.manualGate, 'PENDING', check.name);
    assert.equal(check.ok, true, check.name);
  }
});

test('unknown challenge routes to NEEDS_USER_ACTION with exit 4 and zero external calls', () => {
  const probe = createStrictAuthProbe();
  const outcome = inspectAuthChallenge({ kind: 'unknown', evidence: UNKNOWN_EVIDENCE }, probe.deps);
  assert.equal(outcome.kind, 'unknown');
  assert.equal(outcome.decision, 'needs-user-action');
  assert.equal(outcome.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(outcome.provider, 'none');
  assert.equal(outcome.writes, 0);
  assert.equal(outcome.manualGate, 'PENDING');
  assert.deepEqual(probe.nonScopeCalls(), []);
  assert.equal(probe.calls.some((call) => call.startsWith('scope:')), true);
  assert.equal(probe.calls.filter((call) => call.startsWith('dispose:')).length, probe.calls.filter((call) => call.startsWith('scope:')).length);
});

test('rendered self-test output gates the real challenge and omits prompt values', () => {
  const output = renderAuthSelfTest(runAuthSelfTest());
  assert.match(output, /^AUTH SELF TEST:/m);
  assert.match(output, /check=unknown kind=unknown decision=needs-user-action exit=4 provider=none writes=0 manualGate=PENDING result=PASS/);
  assert.match(output, /realChallengeGate=PENDING/);
  assert.match(output, /no provider auto-selection, no network/);
  assert.match(output, /secretsRead=0 remoteCalls=0 childProcesses=0/);
  assert.doesNotMatch(output, /self-test-placeholder/);
});
