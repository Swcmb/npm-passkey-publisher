// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { computeTotp, createKeePassTotpProvider } from '../../src/auth-broker.js';
import { createKeepassAdapter } from '../../src/keepass-adapter.js';
import { createStrictKeepassCli } from '../fakes/strict-keepass-cli.js';

const SEED = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const ROOT = {
  cliPath: '/usr/bin/keepassxc-cli',
  databasePath: '/home/dev/passwords.kdbx',
  entryReference: 'npm/publisher',
  keyfilePath: '/home/dev/npm-publisher.keyx'
};
const NOW = 59_000;
const CODE = computeTotp(SEED, NOW);
const VERIFIED_TOTP = Object.freeze({
  version: true,
  'entry-metadata': true,
  totp: true,
  'protected-attribute': false
});

function seedCli(seed: string = SEED) {
  return createStrictKeepassCli({
    resultFor: (_call, index) => ({
      stdout: index === 0 ? 'KeePassXC 2.7.7' : seed,
      stderr: '',
      exitCode: 0
    })
  });
}

test('verifiedTotp false fails closed with zero CLI calls and no seed', () => {
  const cli = seedCli();
  const provider = createKeePassTotpProvider({
    adapter: createKeepassAdapter({ verifiedOperations: VERIFIED_TOTP }),
    root: ROOT,
    cli: cli.run,
    verifiedTotp: false,
    now: () => NOW
  });
  const result = provider.readCode();
  assert.equal(result.ok, false);
  assert.equal(result.code, undefined);
  assert.equal(cli.calls.length, 0);
  assert.match(result.reason ?? '', /KEEPASS UNVERIFIED/);
  assert.ok(!JSON.stringify(result).includes(SEED));
});

test('verifiedTotp true cannot bypass the adapter own totp gate (second guard)', () => {
  const cli = seedCli();
  const provider = createKeePassTotpProvider({
    adapter: createKeepassAdapter(),
    root: ROOT,
    cli: cli.run,
    verifiedTotp: true,
    now: () => NOW
  });
  const result = provider.readCode();
  assert.equal(result.ok, false);
  assert.equal(cli.calls.length, 1);
  assert.ok(!JSON.stringify(result).includes(SEED));
});

test('real seed and generated code never leak into reason/argv/env/route result', () => {
  const cli = seedCli();
  const provider = createKeePassTotpProvider({
    adapter: createKeepassAdapter({ verifiedOperations: VERIFIED_TOTP }),
    root: ROOT,
    cli: cli.run,
    verifiedTotp: true,
    now: () => NOW
  });
  const result = provider.readCode();
  assert.equal(result.ok, true);
  assert.equal(result.reason, undefined);

  const withoutCode = { ...result, code: undefined };
  assert.ok(!JSON.stringify(withoutCode).includes(SEED));
  assert.ok(!JSON.stringify(withoutCode).includes(CODE));
  assert.ok(!JSON.stringify(cli.calls).includes(SEED));
  assert.ok(!JSON.stringify(cli.calls).includes(CODE));

  const routeOutput = provider.asRouteDependency()();
  assert.ok(!JSON.stringify(routeOutput).includes(CODE));
  assert.ok(!JSON.stringify(routeOutput).includes(SEED));
});

test('malformed base32 returns a redacted reason without echoing the seed', () => {
  const malformed = 'GEZDGNBVGY3TQOJQ1';
  const cli = seedCli(malformed);
  const provider = createKeePassTotpProvider({
    adapter: createKeepassAdapter({ verifiedOperations: VERIFIED_TOTP }),
    root: ROOT,
    cli: cli.run,
    verifiedTotp: true,
    now: () => NOW
  });
  const result = provider.readCode();
  assert.equal(result.ok, false);
  assert.equal(result.code, undefined);
  assert.ok(!(result.reason ?? '').includes(malformed));
});

test('adapter failure reason is propagated without plaintext seed', () => {
  const cli = createStrictKeepassCli({
    resultFor: (_call, index) => ({
      stdout: index === 0 ? 'KeePassXC 2.7.7' : SEED,
      stderr: `failed with ${SEED}`,
      exitCode: index === 0 ? 0 : 1
    })
  });
  const provider = createKeePassTotpProvider({
    adapter: createKeepassAdapter({ verifiedOperations: VERIFIED_TOTP }),
    root: ROOT,
    cli: cli.run,
    verifiedTotp: true,
    now: () => NOW
  });
  const result = provider.readCode();
  assert.equal(result.ok, false);
  assert.ok(!(result.reason ?? '').includes(SEED));
});
