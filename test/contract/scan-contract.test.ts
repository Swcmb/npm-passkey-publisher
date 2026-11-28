// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { routeCommand, type RouteContext } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import type { ScanRequest } from '../../src/scan.js';
import {
  createStrictFsBoundary,
  createStrictGitBoundary,
  createStrictPackBoundary,
  createStrictRegistryQueryBoundary
} from '../fakes/strict-preflight-boundaries.js';

const CLI_PATH = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const FIXTURE = 'test/fixtures/scan-sample';
const FIXTURE_NAME = '@fixture/scan-sample';
const REGISTRY_URL = 'https://registry.npmjs.org/';
const GIT_REMOTE = 'https://github.com/Swcmb/npm-passkey-publisher.git';

interface SpawnResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface InventorySnapshot {
  schemaVersion: number;
  command: string;
  identity: { name: string; version: string; scope?: string };
  metadata: { observed: { license?: string; repository?: string } };
  repoComparison: { status: string };
  availability: { status: string };
  dryRunFileList: string[];
  exclusionFindings: readonly unknown[];
  remoteWrites: number;
  packaging: { mode: string; frozenRuns: readonly string[] };
  publishPrerequisites: { gates: Record<'stage' | 'direct', { status: string }> };
}

function spawnCli(args: string[]): SpawnResult {
  const result = spawnSync(process.execPath, ['--import', 'tsx', CLI_PATH, ...args], {
    cwd: ROOT,
    encoding: 'utf8'
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

test('AC-C5 smoke: real CLI scan of the fixture exits 0 with a sanitized, complete inventory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'npm-passkey-scan-contract-'));
  const output = join(dir, 'scan.json');
  try {
    const result = spawnCli(['scan', FIXTURE, '--output', output]);
    assert.equal(result.status, EXIT_CODES.success, `stderr=${result.stderr}`);
    assert.equal(result.stderr, '');
    assert.match(result.stdout, /^SCAN INVENTORY:/m);

    const text = readFileSync(output, 'utf8');
    assert.ok(!text.includes('sk-'));
    assert.ok(!text.includes('ghp_'));
    const inventory = JSON.parse(text) as InventorySnapshot;
    assert.equal(inventory.schemaVersion, 1);
    assert.equal(inventory.command, 'scan <dir>');
    assert.equal(inventory.identity.name, FIXTURE_NAME);
    assert.equal(inventory.identity.version, '1.0.0-local');
    assert.equal(inventory.identity.scope, 'fixture');
    assert.equal(inventory.metadata.observed.license, 'GPL-3.0-or-later');
    assert.ok(inventory.metadata.observed.repository);
    assert.equal(inventory.repoComparison.status, 'match');
    assert.equal(inventory.availability.status, 'not-published');
    assert.ok(inventory.dryRunFileList.some((entry: string) => entry === 'package.json' || entry.endsWith('/package.json')));
    assert.ok(inventory.dryRunFileList.some((entry: string) => entry === 'README.md' || entry.endsWith('/README.md')));
    assert.deepEqual(inventory.exclusionFindings, []);
    assert.equal(inventory.remoteWrites, 0);
    assert.equal(inventory.packaging.mode, 'dry-run-only');
    assert.deepEqual(inventory.packaging.frozenRuns, []);
    assert.equal(inventory.publishPrerequisites.gates.stage.status, 'BLOCKED');
    assert.equal(inventory.publishPrerequisites.gates.direct.status, 'BLOCKED');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('injected scan route uses strict boundaries and records zero remote writes', () => {
  const manifest = readFileSync(join(ROOT, FIXTURE, 'package.json'), 'utf8');
  const packageDir = join(ROOT, FIXTURE);
  const fs = createStrictFsBoundary({ [`${packageDir.replace(/\\/g, '/')}/package.json`]: manifest });
  const pack = createStrictPackBoundary({ dryRunFiles: ['package/package.json', 'package/README.md'] });
  const git = createStrictGitBoundary({ remoteUrl: GIT_REMOTE });
  const registryBase = createStrictRegistryQueryBoundary({ defaultResponse: { status: 'not-published' } });
  const remoteWrites: string[] = [];
  const registry = {
    query: (name: string, registryUrl: string) => registryBase.query(name, registryUrl),
    publish: () => { remoteWrites.push('publish'); },
    write: () => { remoteWrites.push('write'); }
  };
  const writes: Array<{ path: string; text: string }> = [];
  const request: ScanRequest = {
    packageDir,
    outputPath: 'D:/tmp/scan-injected.json',
    registryUrl: REGISTRY_URL,
    boundaries: {
      fs,
      pack,
      git,
      registryQuery: registry,
      writeOutput: (path, text) => { writes.push({ path, text }); }
    }
  };
  const context: RouteContext = { scanInputs: request };
  const result = routeCommand(['scan', FIXTURE, '--output', 'D:/tmp/scan-injected.json'], context);

  assert.equal(result.exitCode, EXIT_CODES.success, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(writes.length, 1);
  assert.deepEqual(remoteWrites, []);
  assert.deepEqual(pack.calls, [{ kind: 'dry-run', packageDir: packageDir.replace(/\\/g, '/') }]);
  assert.deepEqual(registryBase.calls, [{ name: FIXTURE_NAME, registryUrl: REGISTRY_URL }]);
  assert.equal(JSON.parse(writes[0]?.text ?? '{}').remoteWrites, 0);
});
