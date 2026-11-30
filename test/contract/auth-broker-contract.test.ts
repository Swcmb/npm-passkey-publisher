// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { computeTotp, createKeePassTotpProvider } from '../../src/auth-broker.js';
import { createKeepassAdapter } from '../../src/keepass-adapter.js';
import { classifyChallenge, routeChallenge, type ProviderPolicy } from '../../src/challenge-router.js';
import { createStrictKeepassCli } from '../fakes/strict-keepass-cli.js';

const SEED = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const ROOT = {
  cliPath: '/usr/bin/keepassxc-cli',
  databasePath: '/home/dev/passwords.kdbx',
  entryReference: 'npm/publisher',
  keyfilePath: '/home/dev/npm-publisher.keyx'
};
const NOW = 59_000;
const VERIFIED_TOTP = Object.freeze({
  version: true,
  'entry-metadata': true,
  totp: true,
  'protected-attribute': false
});
const POLICY: ProviderPolicy = Object.freeze({
  priority: Object.freeze(['totp']),
  allowPassword: false,
  allowManual: false,
  ciMode: false,
  localStageAction: false
});

function setup() {
  const cli = createStrictKeepassCli({
    resultFor: (_call, index) => ({
      stdout: index === 0 ? 'KeePassXC 2.7.7' : SEED,
      stderr: '',
      exitCode: 0
    })
  });
  const adapter = createKeepassAdapter({ verifiedOperations: VERIFIED_TOTP });
  const provider = createKeePassTotpProvider({
    adapter,
    root: ROOT,
    cli: cli.run,
    verifiedTotp: true,
    now: () => NOW
  });
  return { cli, adapter, provider };
}

test('readCode computes a real RFC 6238 code from the injected CLI seed', () => {
  const { provider } = setup();
  const result = provider.readCode();
  assert.equal(result.ok, true);
  assert.equal(result.code, computeTotp(SEED, NOW));
  assert.equal(result.source, 'keepassxc-totp');
  assert.equal(result.manualGate, 'PENDING');
  assert.equal(result.verification, 'mock-or-contract-only');
});

test('adapter argv uses keyfile-only read-only show -a Totp', () => {
  const { cli, provider } = setup();
  provider.readCode();
  assert.equal(cli.calls.length, 2);
  assert.deepEqual(cli.calls[0]?.argv, ['--version']);
  assert.deepEqual(cli.calls[1]?.argv, [
    'show', '-k', ROOT.keyfilePath, '--no-password', '-a', 'Totp',
    ROOT.databasePath, ROOT.entryReference
  ]);
  assert.deepEqual(cli.calls[1]?.env, {});
});

test('asRouteDependency drops the code and keeps only ok', () => {
  const { provider } = setup();
  const output = provider.asRouteDependency()();
  assert.deepEqual(Object.keys(output).sort(), ['ok']);
  assert.equal(output.ok, true);
});

test('plugs into routeChallenge and yields use-totp with provider called exactly once', () => {
  const { provider } = setup();
  let calls = 0;
  const dependency = provider.asRouteDependency();
  const counted = () => {
    calls += 1;
    return dependency();
  };
  const observed = classifyChallenge({
    kind: 'totp',
    evidence: {
      source: 'contract-test',
      observedAt: '2026-11-29T00:00:00.000Z',
      signals: ['totp']
    }
  });
  const result = routeChallenge(observed, POLICY, {
    argv: [],
    env: {},
    securePrompt: () => 'contract-prompt-value',
    readTotp: counted
  });
  assert.equal(result.decision, 'use-totp');
  assert.equal(calls, 1);
});
