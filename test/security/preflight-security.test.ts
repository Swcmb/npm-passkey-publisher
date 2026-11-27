// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  assertCandidateClean,
  createCandidateLedger,
  evaluatePublishPathEvidence,
  runPackagePreflight,
  verifyCandidateAgainstApproval,
  type PublishPathEvidence
} from '../../src/preflight.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';
import {
  FakePreflightClock,
  createStrictFsBoundary,
  createStrictGitBoundary,
  createStrictPackBoundary,
  createStrictRegistryQueryBoundary,
  createStrictTarballInspectBoundary
} from '../fakes/strict-preflight-boundaries.js';

const PACKAGE_DIR = '/fixture/pkg';
const PACKAGE_NAME = 'example-pkg';
const PACKAGE_VERSION = '1.2.3';
const REGISTRY_URL = 'https://registry.npmjs.org/';
const GIT_REMOTE = 'https://git.example.com/example-pkg';
const PACKAGE_JSON_PATH = `${PACKAGE_DIR}/package.json`;
const ARTIFACT_DIR = '/fixture/run-artifacts/run-sec';
const ARTIFACT_NAME = 'example-pkg-1.2.3.tgz';
const ARTIFACT_PATH = `${ARTIFACT_DIR}/${ARTIFACT_NAME}`;

const OPENAI_SENTINEL = TEST_SENTINELS.openai;

function cleanPackageJson(): string {
  return JSON.stringify({
    name: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    license: 'GPL-3.0-or-later',
    repository: { url: GIT_REMOTE },
    private: false
  });
}

function baseFixture() {
  const fs = createStrictFsBoundary({ [PACKAGE_JSON_PATH]: cleanPackageJson() });
  const pack = createStrictPackBoundary({
    dryRunFiles: ['package.json', 'index.js'],
    fsToSeed: fs,
    packFiles: { [ARTIFACT_PATH]: 'clean-bytes' }
  });
  const registry = createStrictRegistryQueryBoundary({
    defaultResponse: { status: 'available', maintainers: ['release-bot'] }
  });
  const git = createStrictGitBoundary({ remoteUrl: GIT_REMOTE });
  const inspect = createStrictTarballInspectBoundary({ defaultEntries: ['package/package.json'] });
  const clock = new FakePreflightClock();
  return { fs, pack, registry, git, inspect, clock, ledger: createCandidateLedger() };
}

function reportHasNoSentinel(value: unknown): void {
  const serialized = JSON.stringify(value) ?? 'null';
  for (const sentinel of Object.values(TEST_SENTINELS)) {
    assert.ok(!serialized.includes(sentinel), `sentinel leaked into observable surface: ${sentinel}`);
  }
}

test('NFR-1: preflight inputs carrying a secret sentinel are rejected before ANY boundary call', () => {
  const cases: Array<{ field: string; patch: Record<string, unknown> }> = [
    { field: 'packageDir', patch: { packageDir: `/fixture/${OPENAI_SENTINEL}/pkg` } },
    { field: 'packageName', patch: { packageName: OPENAI_SENTINEL } },
    { field: 'packageVersion', patch: { packageVersion: OPENAI_SENTINEL } },
    { field: 'registryUrl', patch: { registryUrl: `https://x.invalid/${OPENAI_SENTINEL}` } }
  ];
  for (const item of cases) {
    const f = baseFixture();
    const result = runPackagePreflight({
      packageDir: PACKAGE_DIR,
      packageName: PACKAGE_NAME,
      packageVersion: PACKAGE_VERSION,
      registryUrl: REGISTRY_URL,
      boundaries: { pack: f.pack, fs: f.fs, registryQuery: f.registry, git: f.git },
      ...item.patch
    });
    assert.equal(result.ok, false, `expected rejection for ${item.field}`);
    if (result.ok) continue;
    assert.equal(result.exitCode, EXIT_CODES.policyBlock);
    assert.match(result.error, /secret sentinel/i);
    reportHasNoSentinel(result.report);
    // zero boundary use: no pack, no registry query, no git, no fs reads
    assert.equal(f.pack.calls.length, 0);
    assert.equal(f.registry.calls.length, 0);
    assert.equal(f.git.calls.length, 0);
    assert.equal(f.fs.calls.length, 0);
  }
});

test('NFR-1: sentinel-bearing package.json content is blocked and never reaches the report surface', () => {
  const f = baseFixture();
  f.fs.seedFile(PACKAGE_JSON_PATH, JSON.stringify({
    name: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    license: OPENAI_SENTINEL,
    repository: { url: GIT_REMOTE },
    private: false
  }));
  const result = runPackagePreflight({
    packageDir: PACKAGE_DIR,
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    registryUrl: REGISTRY_URL,
    boundaries: { pack: f.pack, fs: f.fs, registryQuery: f.registry, git: f.git }
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  const codes = (result.report?.findings ?? []).map((finding) => finding.code);
  assert.ok(codes.includes('metadata-secret-sentinel'));
  reportHasNoSentinel(result.report);
});

test('NFR-1: sentinel in registry query response (maintainers) fails closed before candidate freeze', () => {
  const f = baseFixture();
  // fixture data is deliberately sentinel-bearing: scanning untrusted responses is the CORE's job
  const rawRegistry = createStrictRegistryQueryBoundary({
    defaultResponse: { status: 'available', maintainers: [OPENAI_SENTINEL] }
  });
  const result = runPackagePreflight({
    packageDir: PACKAGE_DIR,
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    registryUrl: REGISTRY_URL,
    boundaries: { pack: f.pack, fs: f.fs, registryQuery: rawRegistry, git: f.git }
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  const codes = (result.report?.findings ?? []).map((finding) => finding.code);
  assert.ok(codes.includes('registry-secret-sentinel'));
  reportHasNoSentinel(result.report);
  // no candidate artifact was created
  assert.equal(f.pack.calls.filter((call) => call.kind === 'pack').length, 0);
});

test('NFR-1: sentinel in the Git remote fails closed with a redacted comparison', () => {
  const f = baseFixture();
  const sentinelGit = createStrictGitBoundary({ remoteUrl: `https://x.invalid/${OPENAI_SENTINEL}` });
  const result = runPackagePreflight({
    packageDir: PACKAGE_DIR,
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    registryUrl: REGISTRY_URL,
    boundaries: { pack: f.pack, fs: f.fs, registryQuery: f.registry, git: sentinelGit }
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  const codes = (result.report?.findings ?? []).map((finding) => finding.code);
  assert.ok(codes.includes('repo-git-secret-sentinel'));
  reportHasNoSentinel(result.report);
});

test('NFR-1: sentinel-named file in dry-run list or frozen tarball contents is flagged and redacted', () => {
  const f = baseFixture();
  const dryRunPack = createStrictPackBoundary({
    dryRunFiles: ['package.json', `keys/${OPENAI_SENTINEL}.pem`],
    fsToSeed: f.fs,
    packFiles: { [ARTIFACT_PATH]: 'b' }
  });
  const result = runPackagePreflight({
    packageDir: PACKAGE_DIR,
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    registryUrl: REGISTRY_URL,
    boundaries: { pack: dryRunPack, fs: f.fs, registryQuery: f.registry, git: f.git }
  });
  assert.equal(result.ok, false);
  const codes = (result.report?.findings ?? []).map((finding) => finding.code);
  assert.ok(codes.some((code) => code.startsWith('excluded-file:')));
  reportHasNoSentinel(result.report);

  const frozenContents = createStrictTarballInspectBoundary({
    defaultEntries: ['package/package.json', `package/${OPENAI_SENTINEL}.env`]
  });
  const ledgerResult = f.ledger.freeze({
    runId: 'run-sentinel-contents',
    packageDir: PACKAGE_DIR,
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    artifactDir: ARTIFACT_DIR,
    boundaries: { pack: f.pack, fs: f.fs, inspect: frozenContents },
    clock: f.clock
  });
  assert.equal(ledgerResult.ok, true);
  if (!ledgerResult.ok) return;
  assert.equal(ledgerResult.candidate.clean, false);
  const cleanGate = assertCandidateClean(ledgerResult.candidate);
  assert.equal(cleanGate.ok, false);
  reportHasNoSentinel(ledgerResult.candidate);
});

test('FR-12 tamper: modifying the frozen candidate invalidates the approval with zero further boundary use', () => {
  const f = baseFixture();
  const freeze = f.ledger.freeze({
    runId: 'run-sec',
    packageDir: PACKAGE_DIR,
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    artifactDir: ARTIFACT_DIR,
    boundaries: { pack: f.pack, fs: f.fs, inspect: f.inspect },
    clock: f.clock
  });
  assert.equal(freeze.ok, true);
  if (!freeze.ok) return;
  const candidate = freeze.candidate;
  const digest = `sha256:${createHash('sha256').update('clean-bytes').digest('hex')}`;

  const before = verifyCandidateAgainstApproval(candidate, digest, f.fs);
  assert.equal(before.ok, true);

  // TAMPER the frozen artifact
  f.fs.seedFile(ARTIFACT_PATH, 'tampered-bytes');

  const callsBeforeVerify = {
    pack: f.pack.calls.length,
    registry: f.registry.calls.length,
    git: f.git.calls.length
  };
  const after = verifyCandidateAgainstApproval(candidate, digest, f.fs);
  assert.equal(after.ok, false);
  if (after.ok) return;
  assert.equal(after.exitCode, EXIT_CODES.policyBlock);
  assert.match(after.error, /FROZEN CANDIDATE TAMPERED/);
  // zero child/remote calls as a consequence of the tamper check
  assert.equal(f.pack.calls.length, callsBeforeVerify.pack);
  assert.equal(f.registry.calls.length, callsBeforeVerify.registry);
  assert.equal(f.git.calls.length, callsBeforeVerify.git);
});

test('FR-16/AC-11: unsafe frozen tarball contents block the path before any remote write', () => {
  const f = baseFixture();
  const dirtyInspect = createStrictTarballInspectBoundary({
    defaultEntries: ['package/package.json', 'package/credentials.json']
  });
  const freeze = f.ledger.freeze({
    runId: 'run-dirty',
    packageDir: PACKAGE_DIR,
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    artifactDir: ARTIFACT_DIR,
    boundaries: { pack: f.pack, fs: f.fs, inspect: dirtyInspect },
    clock: f.clock
  });
  assert.equal(freeze.ok, true);
  if (!freeze.ok) return;
  const gate = assertCandidateClean(freeze.candidate);
  assert.equal(gate.ok, false);
  if (gate.ok) return;
  assert.equal(gate.exitCode, EXIT_CODES.policyBlock);
  // no registry read and no pack regeneration after the content hit
  assert.equal(f.registry.calls.length, 0);
  assert.equal(f.pack.calls.filter((call) => call.kind === 'pack').length, 1);
});

test('FR-16: fabricated or absent evidence never enables stage/direct; gate fails closed by default', () => {
  // no evidence at all
  assert.equal(evaluatePublishPathEvidence(undefined, 'stage').ok, false);
  assert.equal(evaluatePublishPathEvidence(undefined, 'direct').ok, false);

  // "proven" flags but no verifiable official source or test record
  const fabricated: PublishPathEvidence = {
    npmVersion: '11.19.1',
    registryKind: 'npmjs',
    noRepackProven: true,
    registryReadBackProven: true,
    evidenceSource: 'I promise npm does this',
    testRecord: 'trust me'
  };
  assert.equal(evaluatePublishPathEvidence([fabricated], 'stage').ok, false);
  assert.equal(evaluatePublishPathEvidence([fabricated], 'direct').ok, false);

  // sentinel-bearing evidence fails closed and leaks nothing
  const sentinelEvidence: PublishPathEvidence = {
    npmVersion: '11.19.1',
    registryKind: 'npmjs',
    noRepackProven: true,
    registryReadBackProven: true,
    evidenceSource: `https://docs.npmjs.com/${OPENAI_SENTINEL}`,
    testRecord: 'record'
  };
  const gate = evaluatePublishPathEvidence([sentinelEvidence], 'stage');
  assert.equal(gate.ok, false);
  if (gate.ok) return;
  assert.equal(gate.exitCode, EXIT_CODES.policyBlock);
  reportHasNoSentinel(gate);
});
