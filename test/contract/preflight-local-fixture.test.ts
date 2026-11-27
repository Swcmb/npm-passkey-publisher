// SPDX-License-Identifier: GPL-3.0-or-later
// local-fixture contract test: touches REAL local `npm pack` on a generated fixture
// package directory. This is a purely local operation — NO Registry contact, no
// npm account, no network write. Automated fake-driven tests do NOT run this path.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCandidateLedger, runPackagePreflight } from '../../src/preflight.js';
import {
  createLocalFsBoundary,
  createLocalGitBoundary,
  createNativePackExecutor,
  createNativeTarballInspector
} from '../../src/preflight-edge.js';
import {
  FakePreflightClock,
  createStrictGitBoundary,
  createStrictRegistryQueryBoundary
} from '../fakes/strict-preflight-boundaries.js';

const FIXTURE_NAME = 'passkey-local-fixture-pkg';
const FIXTURE_VERSION = '0.0.1-local';
const FIXTURE_REMOTE = 'https://fixture.invalid/example-pkg';

function createFixturePackage(): string {
  const root = mkdtempSync(join(tmpdir(), 'passkey-pack-fixture-'));
  const src = join(root, 'src');
  mkdirSync(src);
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: FIXTURE_NAME,
    version: FIXTURE_VERSION,
    license: 'GPL-3.0-or-later',
    repository: { url: FIXTURE_REMOTE },
    private: false,
    main: 'src/index.js'
  }, null, 2));
  writeFileSync(join(src, 'index.js'), 'export const fixture = true;\n');
  return root;
}

function sha256FileHex(path: string): string {
  // independent recomputation via node:crypto — must match the boundary's digest
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

test('local-fixture: real npm pack dry-run proposes the expected file list (no Registry contact)', () => {
  const root = createFixturePackage();
  try {
    const pack = createNativePackExecutor();
    const dryRun = pack.dryRun(root);
    const fileList = dryRun.fileList.map((entry) => entry.replace(/\\/g, '/'));
    assert.ok(fileList.includes('package.json'), `expected package.json in ${JSON.stringify(fileList)}`);
    assert.ok(fileList.some((entry) => entry.endsWith('src/index.js')), `expected src/index.js in ${JSON.stringify(fileList)}`);
    assert.ok(!fileList.some((entry) => /(^|\/)node_modules\//.test(entry)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('local-fixture: real npm pack creates the run-scoped tgz and the freeze chain hashes the real file bytes (no Registry contact)', () => {
  const root = createFixturePackage();
  const artifactDir = mkdtempSync(join(tmpdir(), 'passkey-pack-artifact-'));
  try {
    const pack = createNativePackExecutor();
    const fs = createLocalFsBoundary();
    const inspect = createNativeTarballInspector();
    const ledger = createCandidateLedger();
    const result = ledger.freeze({
      runId: 'run-local-fixture',
      packageDir: root,
      packageName: FIXTURE_NAME,
      packageVersion: FIXTURE_VERSION,
      artifactDir,
      boundaries: { pack, fs, inspect },
      clock: new FakePreflightClock()
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;

    const candidate = result.candidate;
    // core normalizes artifact paths to forward slashes for comparison
    const expectedArtifact = `${artifactDir.replace(/\\/g, '/')}/passkey-local-fixture-pkg-0.0.1-local.tgz`;
    assert.equal(candidate.artifactPath, expectedArtifact);
    const independentlyComputed = sha256FileHex(candidate.artifactPath);
    assert.equal(candidate.digest, `sha256:${independentlyComputed}`);

    const contents = candidate.contents.map((entry) => entry.replace(/\\/g, '/'));
    assert.ok(contents.includes('package/package.json'), JSON.stringify(contents));
    assert.ok(contents.includes('package/src/index.js'), JSON.stringify(contents));
    assert.equal(candidate.clean, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(artifactDir, { recursive: true, force: true });
  }
});

test('local-fixture: full preflight over real local pack/fs/inspect with injected git+registry fakes (no Registry contact)', () => {
  const root = createFixturePackage();
  try {
    // git/registry stay injected: no real network, no real account.
    const strictGit = createStrictGitBoundary({ remoteUrl: FIXTURE_REMOTE });
    const strictRegistry = createStrictRegistryQueryBoundary({
      defaultResponse: { status: 'available', maintainers: [] }
    });
    const result = runPackagePreflight({
      packageDir: root,
      packageName: FIXTURE_NAME,
      packageVersion: FIXTURE_VERSION,
      registryUrl: 'https://registry.npmjs.org/',
      boundaries: {
        pack: createNativePackExecutor(),
        fs: createLocalFsBoundary(),
        registryQuery: strictRegistry,
        git: strictGit
      }
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.report.blocked, false);
    assert.equal(result.report.repoComparison.status, 'match');
    assert.ok(result.report.dryRunFileList.length >= 2);
    assert.deepEqual(result.report.exclusionFindings, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// keep the local git boundary import meaningful: exercise it once on the fixture dir
// (no git repo inside the fixture -> remoteUrl must be undefined, never throw).
test('local-fixture: local git boundary returns undefined without a git repo (local read only)', () => {
  const root = createFixturePackage();
  try {
    const git = createLocalGitBoundary({ cwd: root });
    assert.equal(git.remoteUrl(), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
