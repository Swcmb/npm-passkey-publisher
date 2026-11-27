// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  PREFLIGHT_SCHEMA_VERSION,
  assertCandidateClean,
  createCandidateLedger,
  evaluatePublishPathEvidence,
  runPackagePreflight,
  scanForExclusions,
  verifyCandidateAgainstApproval,
  verifyFrozenCandidate,
  type FrozenCandidate,
  type PublishPathEvidence
} from '../../src/preflight.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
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

function cleanPackageJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    name: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    license: 'GPL-3.0-or-later',
    repository: { url: GIT_REMOTE },
    private: false,
    ...overrides
  });
}

interface FixtureOptions {
  packageJson?: string | undefined;
  dryRunFiles?: readonly string[];
  remoteUrl?: string | null;
  registryResponse?: { status: 'available' | 'not-published'; maintainers?: readonly string[] };
  registryUnavailableFor?: readonly string[];
  expectedAccount?: string;
  packFiles?: Readonly<Record<string, Uint8Array | string>>;
}

interface Fixture {
  fs: ReturnType<typeof createStrictFsBoundary>;
  pack: ReturnType<typeof createStrictPackBoundary>;
  registry: ReturnType<typeof createStrictRegistryQueryBoundary>;
  git: ReturnType<typeof createStrictGitBoundary>;
  inspect: ReturnType<typeof createStrictTarballInspectBoundary>;
  clock: FakePreflightClock;
}

function fixture(options: FixtureOptions = {}): Fixture {
  const fs = createStrictFsBoundary({
    [PACKAGE_JSON_PATH]: options.packageJson ?? cleanPackageJson()
  });
  const pack = createStrictPackBoundary({
    dryRunFiles: options.dryRunFiles ?? ['package.json', 'index.js'],
    fsToSeed: fs
  });
  const registry = createStrictRegistryQueryBoundary({
    defaultResponse: options.registryResponse ?? { status: 'available', maintainers: ['release-bot'] },
    ...(options.registryUnavailableFor === undefined ? {} : { unavailableFor: options.registryUnavailableFor })
  });
  const git = createStrictGitBoundary({
    remoteUrl: options.remoteUrl === undefined ? GIT_REMOTE : (options.remoteUrl ?? undefined)
  });
  const inspect = createStrictTarballInspectBoundary({ defaultEntries: ['package/package.json', 'package/index.js'] });
  return { fs, pack, registry, git, inspect, clock: new FakePreflightClock() };
}

function preflightRequest(f: Fixture, overrides: Record<string, unknown> = {}) {
  return {
    packageDir: PACKAGE_DIR,
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    registryUrl: REGISTRY_URL,
    boundaries: {
      pack: f.pack,
      fs: f.fs,
      registryQuery: f.registry,
      git: f.git
    },
    ...overrides
  };
}

const CLEAN_PACKED_BYTES = 'fake-tarball-bytes-clean';
const ARTIFACT_DIR = '/fixture/run-artifacts/run-abc';
const ARTIFACT_NAME = 'example-pkg-1.2.3.tgz';
const ARTIFACT_PATH = `${ARTIFACT_DIR}/${ARTIFACT_NAME}`;

function sha256HexOf(bytes: Uint8Array | string): string {
  const data = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;
  return createHash('sha256').update(data).digest('hex');
}

function frozenCandidateFixture(): {
  candidate: FrozenCandidate;
  fs: ReturnType<typeof createStrictFsBoundary>;
  pack: ReturnType<typeof createStrictPackBoundary>;
  inspect: ReturnType<typeof createStrictTarballInspectBoundary>;
  clock: FakePreflightClock;
} {
  const fs = createStrictFsBoundary();
  const pack = createStrictPackBoundary({ fsToSeed: fs, packFiles: { [ARTIFACT_PATH]: CLEAN_PACKED_BYTES } });
  const inspect = createStrictTarballInspectBoundary({
    defaultEntries: ['package/package.json', 'package/index.js']
  });
  const clock = new FakePreflightClock(1_760_500_000_000);
  const ledger = createCandidateLedger();
  const result = ledger.freeze({
    runId: 'run-abc',
    packageDir: PACKAGE_DIR,
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    artifactDir: ARTIFACT_DIR,
    boundaries: { pack, fs, inspect },
    clock
  });
  if (!result.ok) throw new Error(`fixture freeze failed: ${result.error}`);
  return { candidate: result.candidate, fs, pack, inspect, clock };
}

test('FR-16 preflight happy path: metadata, repo-vs-Git, availability, dry-run list and exclusion scan all clean', () => {
  const f = fixture();
  const result = runPackagePreflight(preflightRequest(f));

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.report.blocked, false);
  assert.equal(result.report.schemaVersion, PREFLIGHT_SCHEMA_VERSION);
  assert.deepEqual(result.report.identity, { name: PACKAGE_NAME, version: PACKAGE_VERSION });
  assert.equal(result.report.repoComparison.status, 'match');
  assert.equal(result.report.availability.status, 'available');
  assert.equal(result.report.availability.permission, 'listed');
  assert.deepEqual(result.report.dryRunFileList, ['package.json', 'index.js']);
  assert.deepEqual(result.report.exclusionFindings, []);
  assert.deepEqual(result.report.findings, []);
  // read-only: real pack creation is NOT part of the preflight stage
  assert.deepEqual(f.pack.calls.filter((call) => call.kind === 'pack'), []);
  assert.equal(f.pack.calls[0]?.kind, 'dry-run');
});

test('preflight detects metadata name mismatch as a blocker', () => {
  const f = fixture({ packageJson: cleanPackageJson({ name: 'other-pkg' }) });
  const result = runPackagePreflight(preflightRequest(f));
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  const codes = (result.report?.findings ?? []).map((finding) => finding.code);
  assert.ok(codes.includes('metadata-name-mismatch'));
});

test('preflight detects metadata version mismatch as a blocker', () => {
  const f = fixture({ packageJson: cleanPackageJson({ version: '9.9.9' }) });
  const result = runPackagePreflight(preflightRequest(f));
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  const codes = (result.report?.findings ?? []).map((finding) => finding.code);
  assert.ok(codes.includes('metadata-version-mismatch'));
});

test('preflight detects a missing license as a blocker', () => {
  const f = fixture({ packageJson: cleanPackageJson({ license: undefined }) });
  const result = runPackagePreflight(preflightRequest(f));
  assert.equal(result.ok, false);
  const codes = (result.report?.findings ?? []).map((finding) => finding.code);
  assert.ok(codes.includes('metadata-license-missing'));
});

test('preflight detects private:true as a blocker (not publishable)', () => {
  const f = fixture({ packageJson: cleanPackageJson({ private: true }) });
  const result = runPackagePreflight(preflightRequest(f));
  assert.equal(result.ok, false);
  const codes = (result.report?.findings ?? []).map((finding) => finding.code);
  assert.ok(codes.includes('metadata-private-true'));
});

test('preflight detects a missing repository field as a blocker', () => {
  const f = fixture({ packageJson: cleanPackageJson({ repository: undefined }) });
  const result = runPackagePreflight(preflightRequest(f));
  assert.equal(result.ok, false);
  const codes = (result.report?.findings ?? []).map((finding) => finding.code);
  assert.ok(codes.includes('metadata-repository-missing'));
});

test('preflight blocks on an unreadable or invalid package manifest', () => {
  const empty = fixture();
  empty.fs.seedFile(PACKAGE_JSON_PATH, '');
  const r1 = runPackagePreflight(preflightRequest(empty));
  assert.equal(r1.ok, false);
  const codes1 = (r1.report?.findings ?? []).map((finding) => finding.code);
  assert.ok(codes1.includes('package-manifest-unreadable') || codes1.includes('package-manifest-invalid-json'));

  const invalid = fixture({ packageJson: 'not-json' });
  const r2 = runPackagePreflight(preflightRequest(invalid));
  assert.equal(r2.ok, false);
  const codes2 = (r2.report?.findings ?? []).map((finding) => finding.code);
  assert.ok(codes2.includes('package-manifest-invalid-json'));
});

test('preflight repository comparison: normalized git+https and .git suffix still match', () => {
  const f = fixture({
    packageJson: cleanPackageJson({ repository: { url: `git+${GIT_REMOTE}.git` } })
  });
  const result = runPackagePreflight(preflightRequest(f));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.report.repoComparison.status, 'match');
});

test('preflight repository comparison: mismatch, missing remote and missing repository block publish', () => {
  const mismatch = fixture({ remoteUrl: 'https://git.example.com/some-other-repo' });
  const r1 = runPackagePreflight(preflightRequest(mismatch));
  assert.equal(r1.ok, false);
  const c1 = (r1.report?.findings ?? []).map((finding) => finding.code);
  assert.ok(c1.includes('repo-git-mismatch'));
  assert.equal(r1.report?.repoComparison.status, 'mismatch');

  const noRemote = fixture({ remoteUrl: null });
  const r2 = runPackagePreflight(preflightRequest(noRemote));
  assert.equal(r2.ok, false);
  const c2 = (r2.report?.findings ?? []).map((finding) => finding.code);
  assert.ok(c2.includes('repo-git-remote-missing'));

  const noRepository = fixture({ packageJson: cleanPackageJson({ repository: undefined }) });
  const r3 = runPackagePreflight(preflightRequest(noRepository));
  assert.equal(r3.ok, false);
  assert.ok((r3.report?.findings ?? []).some((finding) => finding.code === 'metadata-repository-missing'));
});

test('preflight registry availability: unavailable query fails closed and blocks', () => {
  const f = fixture({ registryUnavailableFor: [PACKAGE_NAME] });
  const result = runPackagePreflight(preflightRequest(f));
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  const codes = (result.report?.findings ?? []).map((finding) => finding.code);
  assert.ok(codes.includes('registry-unavailable'));
  assert.equal(result.report?.availability.status, 'unavailable');
});

test('preflight registry availability: not-published is informational, not blocking', () => {
  const f = fixture({ registryResponse: { status: 'not-published' } });
  const result = runPackagePreflight(preflightRequest(f));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.report.availability.status, 'not-published');
  assert.ok(result.report.findings.every((finding) => finding.severity !== 'blocker'));
});

test('preflight permission: expected account missing from maintainers blocks; listed account passes', () => {
  const missing = fixture({ expectedAccount: 'release-bot' });
  const r1 = runPackagePreflight(preflightRequest(missing, { expectedAccount: 'some-other-account' }));
  assert.equal(r1.ok, false);
  const c1 = (r1.report?.findings ?? []).map((finding) => finding.code);
  assert.ok(c1.includes('permission-missing'));

  const listed = fixture({ expectedAccount: 'release-bot' });
  const r2 = runPackagePreflight(preflightRequest(listed, { expectedAccount: 'release-bot' }));
  assert.equal(r2.ok, true);
});

test('preflight blocks on sensitive files in the dry-run file list', () => {
  const f = fixture({
    dryRunFiles: ['package.json', 'index.js', '.env', 'keys/server.pem', 'node_modules/leftover.js']
  });
  const result = runPackagePreflight(preflightRequest(f));
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  const codes = (result.report?.findings ?? []).map((finding) => finding.code);
  assert.ok(codes.some((code) => code.startsWith('excluded-file:')));
  // the full proposed list is still reported (read-only report)
  assert.deepEqual(result.report?.dryRunFileList, ['package.json', 'index.js', '.env', 'keys/server.pem', 'node_modules/leftover.js']);
});

test('scanForExclusions covers env files, keys, credentials, tokens, databases, caches and VCS dirs', () => {
  const paths = [
    'package/.env',
    'package/.env.local',
    'package/keys/server.pem',
    'package/keys/server.key',
    'package/config/credentials.json',
    'package/config/credential.txt',
    'package/secrets/api.yaml',
    'package/secret/token.json',
    'package/db/cache.sqlite',
    'package/db/cache.sqlite3',
    'package/db/dump.db',
    'package/db/vault.kdbx',
    'package/.npmrc',
    'package/id_rsa',
    'package/id_ed25519',
    'package/node_modules/x/index.js',
    'package/.git/config',
    'package/.cache/thing'
  ];
  const findings = scanForExclusions(paths);
  const reported = new Set(paths.filter((path) => findings.some((finding) => finding.detail.includes(path))));
  for (const path of paths) {
    assert.ok(reported.has(path), `expected exclusion finding for ${path}`);
  }
  assert.ok(findings.every((finding) => finding.severity === 'blocker'));
  assert.deepEqual(scanForExclusions(['package.json', 'src/index.ts']), []);
});

test('createFrozenCandidateTarball: real-bytes digest, run-scoped freeze, contents scan, injected clock', () => {
  const f = frozenCandidateFixture();
  const candidate = f.candidate;
  assert.equal(candidate.runId, 'run-abc');
  assert.equal(candidate.artifactPath, ARTIFACT_PATH);
  assert.equal(candidate.digest, `sha256:${sha256HexOf(CLEAN_PACKED_BYTES)}`);
  assert.equal(candidate.frozenAt, f.clock.now().toISOString());
  assert.deepEqual([...candidate.contents], ['package/package.json', 'package/index.js']);
  assert.equal(candidate.clean, true);
  assert.deepEqual(candidate.contentExclusions, []);
  // pack ran exactly once
  const packCalls = f.pack.calls.filter((call) => call.kind === 'pack');
  assert.equal(packCalls.length, 1);
  // digest came from FILE BYTES of the artifact only — never the source directory
  const hashPaths = f.fs.calls.filter((call) => call.kind === 'sha256').map((call) => call.path);
  assert.ok(hashPaths.length >= 1);
  assert.ok(hashPaths.every((path) => path === ARTIFACT_PATH));
});

test('candidate ledger refuses regeneration under the same run; pack is not called again', () => {
  const fs = createStrictFsBoundary();
  const pack = createStrictPackBoundary({ fsToSeed: fs, packFiles: { [ARTIFACT_PATH]: CLEAN_PACKED_BYTES } });
  const inspect = createStrictTarballInspectBoundary({ defaultEntries: ['package/package.json'] });
  const clock = new FakePreflightClock();
  const ledger = createCandidateLedger();
  const first = ledger.freeze({
    runId: 'run-dup',
    packageDir: PACKAGE_DIR,
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    artifactDir: ARTIFACT_DIR,
    boundaries: { pack, fs, inspect },
    clock
  });
  assert.equal(first.ok, true);
  const second = ledger.freeze({
    runId: 'run-dup',
    packageDir: PACKAGE_DIR,
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    artifactDir: ARTIFACT_DIR,
    boundaries: { pack, fs, inspect },
    clock
  });
  assert.equal(second.ok, false);
  if (second.ok) return;
  assert.equal(second.exitCode, EXIT_CODES.policyBlock);
  assert.match(second.error, /CANDIDATE FROZEN/);
  const packCalls = pack.calls.filter((call) => call.kind === 'pack');
  assert.equal(packCalls.length, 1);
  assert.deepEqual(ledger.frozenRuns(), ['run-dup']);
});

test('candidate ledger allows distinct runs and exposes candidateFor', () => {
  const fs = createStrictFsBoundary();
  const pack = createStrictPackBoundary({ fsToSeed: fs, packFiles: { [ARTIFACT_PATH]: CLEAN_PACKED_BYTES } });
  const inspect = createStrictTarballInspectBoundary({ defaultEntries: ['package/package.json'] });
  const clock = new FakePreflightClock();
  const ledger = createCandidateLedger();
  for (const runId of ['run-a', 'run-b']) {
    const result = ledger.freeze({
      runId,
      packageDir: PACKAGE_DIR,
      packageName: PACKAGE_NAME,
      packageVersion: PACKAGE_VERSION,
      artifactDir: ARTIFACT_DIR,
      boundaries: { pack, fs, inspect },
      clock
    });
    assert.equal(result.ok, true);
  }
  assert.deepEqual([...ledger.frozenRuns()].sort(), ['run-a', 'run-b']);
  assert.equal(ledger.candidateFor('run-a')?.digest, `sha256:${sha256HexOf(CLEAN_PACKED_BYTES)}`);
  assert.equal(ledger.candidateFor('run-missing'), undefined);
});

test('candidate contents exclusion hits make the candidate unclean and assertCandidateClean blocks', () => {
  const fs = createStrictFsBoundary();
  const pack = createStrictPackBoundary({ fsToSeed: fs, packFiles: { [ARTIFACT_PATH]: 'bytes-with-env' } });
  const inspect = createStrictTarballInspectBoundary({
    defaultEntries: ['package/package.json', 'package/.env']
  });
  const ledger = createCandidateLedger();
  const result = ledger.freeze({
    runId: 'run-dirty',
    packageDir: PACKAGE_DIR,
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    artifactDir: ARTIFACT_DIR,
    boundaries: { pack, fs, inspect },
    clock: new FakePreflightClock()
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.candidate.clean, false);
  assert.ok(result.candidate.contentExclusions.some((finding) => finding.code.startsWith('excluded-file:')));
  const gate = assertCandidateClean(result.candidate);
  assert.equal(gate.ok, false);
  if (gate.ok) return;
  assert.equal(gate.exitCode, EXIT_CODES.policyBlock);
});

test('candidate artifact location must be run-scoped: inside the package dir is a usage error', () => {
  const fs = createStrictFsBoundary();
  const pack = createStrictPackBoundary({ fsToSeed: fs, packFiles: { [`${PACKAGE_DIR}/x.tgz`]: 'b' } });
  const ledger = createCandidateLedger();
  const result = ledger.freeze({
    runId: 'run-bad-dir',
    packageDir: PACKAGE_DIR,
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    artifactDir: `${PACKAGE_DIR}/artifacts`,
    boundaries: { pack, fs, inspect: createStrictTarballInspectBoundary({}) },
    clock: new FakePreflightClock()
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  const packCalls = pack.calls.filter((call) => call.kind === 'pack');
  assert.equal(packCalls.length, 0);
});

test('pack reporting an unexpected artifact path is treated as substitution and rejected', () => {
  const fs = createStrictFsBoundary();
  const pack = createStrictPackBoundary({
    fsToSeed: fs,
    packFiles: { [ARTIFACT_PATH]: CLEAN_PACKED_BYTES },
    packResultOverride: { artifactPath: `${ARTIFACT_DIR}/somewhere-else.tgz` }
  });
  const ledger = createCandidateLedger();
  const result = ledger.freeze({
    runId: 'run-sub',
    packageDir: PACKAGE_DIR,
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    artifactDir: ARTIFACT_DIR,
    boundaries: { pack, fs, inspect: createStrictTarballInspectBoundary({}) },
    clock: new FakePreflightClock()
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.match(result.error, /CANDIDATE SUBSTITUTION/);
});

test('verifyFrozenCandidate: unchanged bytes verify; tampered bytes fail with policy block', () => {
  const f = frozenCandidateFixture();
  const verified = verifyFrozenCandidate(f.candidate, f.fs);
  assert.equal(verified.ok, true);
  if (!verified.ok) return;
  assert.equal(verified.digest, `sha256:${sha256HexOf(CLEAN_PACKED_BYTES)}`);

  // TAMPER: modify the frozen file under the same approval
  f.fs.seedFile(ARTIFACT_PATH, 'tampered-bytes');
  const tampered = verifyFrozenCandidate(f.candidate, f.fs);
  assert.equal(tampered.ok, false);
  if (tampered.ok) return;
  assert.equal(tampered.exitCode, EXIT_CODES.policyBlock);
  assert.match(tampered.error, /FROZEN CANDIDATE TAMPERED/);
});

test('verifyCandidateAgainstApproval binds the approval digest to the re-hashed file bytes', () => {
  const f = frozenCandidateFixture();
  const digest = `sha256:${sha256HexOf(CLEAN_PACKED_BYTES)}`;

  const okApproval = verifyCandidateAgainstApproval(f.candidate, digest, f.fs);
  assert.equal(okApproval.ok, true);

  const wrongApproval = verifyCandidateAgainstApproval(f.candidate, 'sha256:deadbeef', f.fs);
  assert.equal(wrongApproval.ok, false);
  if (wrongApproval.ok) return;
  assert.equal(wrongApproval.exitCode, EXIT_CODES.policyBlock);

  // tamper then verify: approval invalid, and no pack regeneration occurred
  f.fs.seedFile(ARTIFACT_PATH, 'tampered');
  const afterTamper = verifyCandidateAgainstApproval(f.candidate, digest, f.fs);
  assert.equal(afterTamper.ok, false);
  assert.equal(f.pack.calls.filter((call) => call.kind === 'pack').length, 1);
});

test('missing frozen artifact fails closed (re-hash before every package-related remote write)', () => {
  const fs = createStrictFsBoundary();
  const candidate: FrozenCandidate = {
    runId: 'run-missing',
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    artifactPath: ARTIFACT_PATH,
    digest: `sha256:${sha256HexOf('anything')}`,
    contents: [],
    contentExclusions: [],
    clean: true,
    frozenAt: new Date(0).toISOString()
  };
  const result = verifyFrozenCandidate(candidate, fs);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
});

const VALID_EVIDENCE: PublishPathEvidence = {
  npmVersion: '11.19.1',
  registryKind: 'npmjs',
  noRepackProven: true,
  registryReadBackProven: true,
  evidenceSource: '(npm 11.19.1 docs) https://docs.npmjs.com/cli/v11/commands/npm-publish',
  testRecord: 'T-13 real-gate record: stage consumes frozen tgz without repack; registry read-back digest matched'
};

test('evidence gate: default state blocks both stage and direct publish paths (exit 3)', () => {
  for (const path of ['stage', 'direct'] as const) {
    const blocked = evaluatePublishPathEvidence(undefined, path);
    assert.equal(blocked.ok, false);
    if (blocked.ok) continue;
    assert.equal(blocked.exitCode, EXIT_CODES.policyBlock);
    assert.match(blocked.error, /EVIDENCE GATE BLOCKED/);
  }
  const emptyBlocked = evaluatePublishPathEvidence([], 'stage');
  assert.equal(emptyBlocked.ok, false);
});

test('evidence gate: stage requires no-repack proof; direct additionally requires registry read-back proof', () => {
  const stageOk = evaluatePublishPathEvidence([VALID_EVIDENCE], 'stage');
  assert.equal(stageOk.ok, true);

  const noRepackUnproven: PublishPathEvidence = { ...VALID_EVIDENCE, noRepackProven: false };
  const stageBlocked = evaluatePublishPathEvidence([noRepackUnproven], 'stage');
  assert.equal(stageBlocked.ok, false);
  if (stageBlocked.ok) return;
  assert.equal(stageBlocked.exitCode, EXIT_CODES.policyBlock);
  assert.match(stageBlocked.error, /no-repack/);

  const directOk = evaluatePublishPathEvidence([VALID_EVIDENCE], 'direct');
  assert.equal(directOk.ok, true);

  const readBackUnproven: PublishPathEvidence = { ...VALID_EVIDENCE, registryReadBackProven: false };
  const directBlocked = evaluatePublishPathEvidence([readBackUnproven], 'direct');
  assert.equal(directBlocked.ok, false);
  if (directBlocked.ok) return;
  assert.equal(directBlocked.exitCode, EXIT_CODES.policyBlock);
  assert.match(directBlocked.error, /read-back/);
});

test('evidence gate is version-specific: evidence for a different npm version does not enable the path', () => {
  const wrongVersion: PublishPathEvidence = { ...VALID_EVIDENCE, npmVersion: '10.9.0' };
  const blocked = evaluatePublishPathEvidence([wrongVersion], 'stage', '11.19.1');
  assert.equal(blocked.ok, false);
  const enabled = evaluatePublishPathEvidence([wrongVersion], 'stage', '10.9.0');
  assert.equal(enabled.ok, true);
});

test('evidence gate rejects evidence whose source is not a versioned official npm ref', () => {
  const unofficial: PublishPathEvidence = { ...VALID_EVIDENCE, evidenceSource: 'some blog post' };
  const blocked = evaluatePublishPathEvidence([unofficial], 'stage');
  assert.equal(blocked.ok, false);
  const noVersion: PublishPathEvidence = {
    ...VALID_EVIDENCE,
    evidenceSource: 'https://docs.npmjs.com/cli/commands/npm-publish'
  };
  const blocked2 = evaluatePublishPathEvidence([noVersion], 'stage');
  assert.equal(blocked2.ok, false);
  const noRecord: PublishPathEvidence = { ...VALID_EVIDENCE, testRecord: '' };
  const blocked3 = evaluatePublishPathEvidence([noRecord], 'stage');
  assert.equal(blocked3.ok, false);
});

test('Minor-2: artifact-inside-package guard is case-insensitive on Windows-style paths', () => {
  const fs = createStrictFsBoundary();
  const pack = createStrictPackBoundary({ fsToSeed: fs, packFiles: { 'c:/pkg/artifacts/x-1.2.3.tgz': 'b' } });
  const ledger = createCandidateLedger();
  const result = ledger.freeze({
    runId: 'run-case',
    packageDir: 'c:\\pkg',
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    artifactDir: 'C:\\PKG\\artifacts',
    boundaries: { pack, fs, inspect: createStrictTarballInspectBoundary({}) },
    clock: new FakePreflightClock()
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.equal(pack.calls.filter((call) => call.kind === 'pack').length, 0);
});

test('Minor-2: ".." traversal is rejected in the package dir as well as the artifact dir', () => {
  const fs = createStrictFsBoundary();
  const pack = createStrictPackBoundary({ fsToSeed: fs, packFiles: {} });
  const ledger = createCandidateLedger();
  const result = ledger.freeze({
    runId: 'run-dotdot-pkg',
    packageDir: 'c:\\pkg\\..\\escape',
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    artifactDir: ARTIFACT_DIR,
    boundaries: { pack, fs, inspect: createStrictTarballInspectBoundary({}) },
    clock: new FakePreflightClock()
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.equal(pack.calls.filter((call) => call.kind === 'pack').length, 0);
});

test('Minor-4: repository comparison lowercases scheme/host but preserves path case', () => {
  const sameHostDifferentCase = fixture({
    packageJson: cleanPackageJson({ repository: { url: 'https://Git.Example.COM/example-pkg' } })
  });
  const r1 = runPackagePreflight(preflightRequest(sameHostDifferentCase));
  assert.equal(r1.ok, true);
  if (!r1.ok) return;
  assert.equal(r1.report.repoComparison.status, 'match');

  const differentPathCase = fixture({
    packageJson: cleanPackageJson({ repository: { url: 'https://git.example.com/Example-PKG' } })
  });
  const r2 = runPackagePreflight(preflightRequest(differentPathCase));
  assert.equal(r2.ok, false);
  assert.equal(r2.report?.repoComparison.status, 'mismatch');
});
