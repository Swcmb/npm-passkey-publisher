// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { COMMANDS, renderHelp } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { runScan, type ScanRequest, type ScanResult } from '../../src/scan.js';
import {
  createStrictFsBoundary,
  createStrictGitBoundary,
  createStrictPackBoundary,
  createStrictRegistryQueryBoundary
} from '../fakes/strict-preflight-boundaries.js';

const DIR = 'D:/fake/scan-sample';
const MANIFEST = `${DIR}/package.json`;
const OUTPUT = 'D:/tmp/scan-inventory.json';
const REGISTRY_URL = 'https://registry.npmjs.org/';
const REMOTE = 'https://fixture.invalid/example-pkg';
const NAME = '@fixture/scan-sample';
const VERSION = '1.0.0-local';

function manifestText(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    name: NAME,
    version: VERSION,
    license: 'GPL-3.0-or-later',
    repository: REMOTE,
    private: false,
    description: 'read-only scan fixture',
    ...overrides
  });
}

interface Harness {
  request: ScanRequest;
  writes: Array<{ path: string; text: string }>;
  pack: ReturnType<typeof createStrictPackBoundary>;
  fs: ReturnType<typeof createStrictFsBoundary>;
  git: ReturnType<typeof createStrictGitBoundary>;
  registry: ReturnType<typeof createStrictRegistryQueryBoundary>;
}

function harness(options: {
  manifest?: string | undefined;
  dryRunFiles?: readonly string[];
  outputPath?: string;
  packageDir?: string;
} = {}): Harness {
  const packageDir = options.packageDir ?? DIR;
  const seeded = options.manifest === undefined
    ? { [`${packageDir}/package.json`]: manifestText() }
    : options.manifest === ''
      ? {}
      : { [`${packageDir}/package.json`]: options.manifest };
  const fs = createStrictFsBoundary(seeded);
  const pack = createStrictPackBoundary({ dryRunFiles: options.dryRunFiles ?? ['package/package.json', 'package/README.md'] });
  const git = createStrictGitBoundary({ remoteUrl: REMOTE });
  const registry = createStrictRegistryQueryBoundary({ defaultResponse: { status: 'not-published' } });
  const writes: Array<{ path: string; text: string }> = [];
  const request: ScanRequest = {
    packageDir,
    outputPath: options.outputPath === undefined ? OUTPUT : options.outputPath,
    registryUrl: REGISTRY_URL,
    boundaries: {
      fs,
      pack,
      git,
      registryQuery: registry,
      writeOutput: (path, text) => { writes.push({ path, text }); }
    }
  };
  return { request, writes, pack, fs, git, registry };
}

test('scan registry marks the command available with real read-only inputs and effects', () => {
  const command = COMMANDS.find((candidate) => candidate.name === 'scan <dir>');
  assert.ok(command);
  assert.equal(command.status, 'available');
  assert.match(command.inputs, /directory/i);
  assert.match(command.effects, /dry-run/i);
  assert.match(command.effects, /zero remote writes/i);
  assert.match(command.confirmations, /none/i);
  assert.match(renderHelp(), /^- scan <dir> \[available\]$/m);
});

test('scan happy path: complete sanitized inventory, only dry-run, one local output write, zero remote writes', () => {
  const h = harness();
  const result = runScan(h.request);

  assert.equal(result.ok, true);
  assert.equal(result.exitCode, EXIT_CODES.success);
  const inventory = result.inventory;
  assert.ok(inventory);
  assert.equal(inventory.command, 'scan <dir>');
  assert.equal(inventory.identity.name, NAME);
  assert.equal(inventory.identity.version, VERSION);
  assert.equal(inventory.identity.scope, 'fixture');
  assert.equal(inventory.metadata.observed.license, 'GPL-3.0-or-later');
  assert.equal(inventory.metadata.observed.repository, REMOTE);
  assert.equal(inventory.metadata.observed.private, undefined);
  assert.equal(inventory.repoComparison.status, 'match');
  assert.equal(inventory.availability.status, 'not-published');
  assert.deepEqual(inventory.exclusionFindings, []);
  assert.ok(inventory.dryRunFileList.includes('package/package.json'));
  assert.equal(inventory.remoteWrites, 0);
  assert.equal(inventory.packaging.mode, 'dry-run-only');
  assert.deepEqual(inventory.packaging.frozenRuns, []);
  assert.equal(inventory.publishPrerequisites.gates.stage.status, 'BLOCKED');
  assert.equal(inventory.publishPrerequisites.gates.direct.status, 'BLOCKED');

  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0]?.path, OUTPUT);
  const written = h.writes[0]?.text ?? '';
  assert.deepEqual(JSON.parse(written), JSON.parse(JSON.stringify(inventory)));
  assert.ok(!written.includes('sk-'));
  assert.deepEqual(h.pack.calls, [{ kind: 'dry-run', packageDir: DIR }]);
  assert.deepEqual(h.git.calls, ['origin']);
  assert.deepEqual(h.registry.calls, [{ name: NAME, registryUrl: REGISTRY_URL }]);
  assert.ok(h.fs.calls.some((call) => call.kind === 'read-text' && call.path === MANIFEST));
});

test('scan sanitizes secret sentinels found in untrusted dry-run file names', () => {
  const sentinel = 'ghp_abcdef123456';
  const h = harness({ dryRunFiles: ['package/package.json', `package/credentials/${sentinel}.txt`] });
  const result = runScan(h.request);

  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  const written = h.writes[0]?.text ?? '';
  assert.ok(written.length > 0);
  assert.ok(!written.includes(sentinel), 'secret sentinel leaked into the inventory');
  assert.ok(written.includes('[REDACTED]'));
  assert.ok(result.inventory?.exclusionFindings.some((finding) => finding.code === 'excluded-file:secret-sentinel'));
  assert.equal(h.registry.calls.length, 1);
  assert.ok(!h.pack.calls.some((call) => call.kind === 'pack'));
});

test('scan missing package.json exits 2 with zero boundary or output side effects', () => {
  const h = harness({ manifest: '' });
  const result = runScan(h.request);

  assert.equal(result.ok, false);
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.match(result.error, /package\.json/i);
  assert.equal(h.writes.length, 0);
  assert.deepEqual(h.pack.calls, []);
  assert.deepEqual(h.git.calls, []);
  assert.deepEqual(h.registry.calls, []);
  assert.ok(!h.fs.calls.some((call) => call.kind === 'freeze'));
});

test('scan secret-bearing package dir or output path exits 3 before any boundary call', () => {
  for (const override of [
    { packageDir: `D:/fake/${'sk-secretvalue123456'}`, outputPath: OUTPUT },
    { packageDir: DIR, outputPath: `D:/tmp/${'github_pat_secretvalue123'}/scan.json` }
  ] satisfies Array<{ packageDir: string; outputPath: string }>) {
    const h = harness(override);
    const result = runScan(h.request);
    assert.equal(result.exitCode, EXIT_CODES.policyBlock);
    assert.equal(h.writes.length, 0);
    assert.deepEqual(h.pack.calls, []);
    assert.deepEqual(h.git.calls, []);
    assert.deepEqual(h.registry.calls, []);
    assert.ok(!JSON.stringify(result).includes('sk-secretvalue123456'));
    assert.ok(!JSON.stringify(result).includes('github_pat_secretvalue123'));
  }
});

test('scan result type keeps a single sanitized inventory shape', () => {
  const h = harness();
  const result: ScanResult = runScan(h.request);
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.inventory.remoteWrites, 0);
});
