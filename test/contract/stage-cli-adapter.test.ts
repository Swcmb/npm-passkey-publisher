// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Contract tests for the real npm stage CLI adapter. All child processes are
 * replaced by a recording fake runner; no real npm process or Registry write.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { NpmProcessResult, NpmProcessRunner } from '../../src/npm-exec.js';
import {
  IllegalStageUseError,
  RegistryReadUnavailableError,
  StageActionFailedError,
  StageActionUnavailableError,
  type StageApprovalRecord
} from '../../src/stage-boundaries.js';
import { createStageCliAdapter } from '../../src/stage-cli-adapter.js';

const PACKAGE = 'npm-passkey-disposable-test';
const STAGE_ID = 'st_abc123';
const DIGEST = `sha256:${'a'.repeat(64)}`;
const APPROVAL: StageApprovalRecord = {
  packageName: PACKAGE,
  packageVersion: '1.0.0',
  stageId: STAGE_ID,
  tarballHash: DIGEST,
  targetAccount: 'ianwusb',
  manifestHash: `sha256:${'b'.repeat(64)}`
};

interface FakeRunner {
  readonly runner: NpmProcessRunner;
  readonly calls: string[][];
}

function fakeRunner(responses: Readonly<Record<string, NpmProcessResult>>): FakeRunner {
  const calls: string[][] = [];
  const runner: NpmProcessRunner = (args) => {
    calls.push([...args]);
    return responses[args.join(' ')] ?? { stdout: '', stderr: '', exitCode: 0 };
  };
  return { runner, calls };
}

test('versionMetadata parses npm view version and dist-tags JSON', () => {
  const { runner, calls } = fakeRunner({
    'view npm-passkey-disposable-test version --json': { stdout: '"1.2.3"\n', exitCode: 0 },
    'view npm-passkey-disposable-test dist-tags --json': { stdout: '{"latest":"1.2.3","beta":"1.3.0"}\n', exitCode: 0 }
  });
  const adapter = createStageCliAdapter({ runner, executionMode: 'recorded' });
  assert.deepEqual(adapter.versionMetadata(PACKAGE), {
    version: '1.2.3',
    distTags: { latest: '1.2.3', beta: '1.3.0' }
  });
  assert.equal(calls.length, 2);
});

test('tarballSha256 converts sha256 integrity to sha256:<hex>', () => {
  const integrity = `sha256-${Buffer.from('a'.repeat(64), 'hex').toString('base64')}`;
  const { runner } = fakeRunner({
    [`view ${PACKAGE}@1.2.3 dist.integrity --json`]: { stdout: `"${integrity}"\n`, exitCode: 0 }
  });
  const adapter = createStageCliAdapter({ runner, executionMode: 'recorded' });
  assert.equal(adapter.tarballSha256(PACKAGE, '1.2.3'), DIGEST);
});

test('tarballSha256 fails closed on non-sha256 integrity', () => {
  const { runner } = fakeRunner({
    [`view ${PACKAGE}@1.2.3 dist.integrity --json`]: { stdout: '"sha512-abc"\n', exitCode: 0 }
  });
  const adapter = createStageCliAdapter({ runner, executionMode: 'recorded' });
  assert.throws(() => adapter.tarballSha256(PACKAGE, '1.2.3'), RegistryReadUnavailableError);
});

test('list and inspect parse JSON stage records', () => {
  const record = { stageId: STAGE_ID, packageName: PACKAGE, packageVersion: '1.2.3', status: 'staged' };
  const { runner } = fakeRunner({
    'stage list --json': { stdout: JSON.stringify([record]), exitCode: 0 },
    [`stage view ${STAGE_ID} --json`]: { stdout: JSON.stringify(record), exitCode: 0 }
  });
  const adapter = createStageCliAdapter({ runner, executionMode: 'recorded' });
  assert.deepEqual(adapter.list({}), [record]);
  assert.deepEqual(adapter.inspect(STAGE_ID), record);
});

test('readArtifactDigest returns staged digest and fails closed without it', () => {
  const okRunner = fakeRunner({
    [`stage view ${STAGE_ID} --json`]: { stdout: `{"sha256":"${DIGEST}"}`, exitCode: 0 }
  });
  assert.equal(
    createStageCliAdapter({ runner: okRunner.runner, executionMode: 'recorded' }).readArtifactDigest(STAGE_ID),
    DIGEST
  );
  const missingRunner = fakeRunner({
    [`stage view ${STAGE_ID} --json`]: { stdout: '{"status":"staged"}', exitCode: 0 }
  });
  assert.throws(
    () => createStageCliAdapter({ runner: missingRunner.runner, executionMode: 'recorded' }).readArtifactDigest(STAGE_ID),
    RegistryReadUnavailableError
  );
});

test('publish is blocked without allowWrites opt-in', () => {
  const { runner, calls } = fakeRunner({});
  const adapter = createStageCliAdapter({ runner, executionMode: 'recorded' });
  assert.throws(
    () => adapter.publish({ runId: 'r1', packageName: PACKAGE, packageVersion: '1.2.3', artifactPath: 'candidate.tgz', registryUrl: 'https://registry.npmjs.org', account: 'ianwusb' }),
    StageActionFailedError
  );
  assert.equal(calls.length, 0, 'blocked writes must not spawn a process');
});

test('publish is blocked for a non-disposable package even with allowWrites', () => {
  const { runner, calls } = fakeRunner({});
  const adapter = createStageCliAdapter({
    runner,
    executionMode: 'recorded',
    allowWrites: true,
    disposablePackages: ['other-package']
  });
  assert.throws(
    () => adapter.publish({ runId: 'r1', packageName: PACKAGE, packageVersion: '1.2.3', artifactPath: 'candidate.tgz', registryUrl: 'https://registry.npmjs.org', account: 'ianwusb' }),
    StageActionFailedError
  );
  assert.equal(calls.length, 0);
});

test('publish succeeds with opt-in and parses a UUID stage id from output', () => {
  const uuid = '123e4567-e89b-12d3-a456-426614174000';
  const { runner, calls } = fakeRunner({
    'stage publish candidate.tgz': { stdout: `staged ${uuid}\n`, exitCode: 0 }
  });
  const adapter = createStageCliAdapter({
    runner,
    executionMode: 'recorded',
    allowWrites: true,
    disposablePackages: [PACKAGE]
  });
  assert.deepEqual(
    adapter.publish({ runId: 'r1', packageName: PACKAGE, packageVersion: '1.2.3', artifactPath: 'candidate.tgz', registryUrl: 'https://registry.npmjs.org', account: 'ianwusb' }),
    { stageId: uuid }
  );
  assert.deepEqual(calls[0], ['stage', 'publish', 'candidate.tgz']);
});

test('publish fails closed when the stage id cannot be determined', () => {
  const { runner } = fakeRunner({
    'stage publish candidate.tgz': { stdout: 'staged\n', exitCode: 0 }
  });
  const adapter = createStageCliAdapter({
    runner,
    executionMode: 'recorded',
    allowWrites: true,
    disposablePackages: [PACKAGE]
  });
  assert.throws(
    () => adapter.publish({ runId: 'r1', packageName: PACKAGE, packageVersion: '1.2.3', artifactPath: 'candidate.tgz', registryUrl: 'https://registry.npmjs.org', account: 'ianwusb' }),
    StageActionUnavailableError
  );
});

test('download parses the npm stage download --json envelope into a descriptor', () => {
  const { runner, calls } = fakeRunner({
    [`stage download ${STAGE_ID} --json`]: {
      stdout: JSON.stringify({
        [PACKAGE]: {
          id: `${PACKAGE}@1.2.3`,
          name: PACKAGE,
          version: '1.2.3',
          size: 903,
          unpackedSize: 1458,
          shasum: 'c8a48ff443dc8b89f8c8d4bb6d875eb2d66adb92',
          integrity: `sha512-${Buffer.from('a'.repeat(64), 'hex').toString('base64')}`,
          filename: `${PACKAGE}-1.2.3.tgz`,
          entryCount: 3
        }
      }),
      exitCode: 0
    }
  });
  const adapter = createStageCliAdapter({ runner, executionMode: 'recorded' });
  const descriptor = adapter.download(STAGE_ID);
  assert.equal(descriptor.packageName, PACKAGE);
  assert.equal(descriptor.packageVersion, '1.2.3');
  assert.equal(descriptor.filename, `${PACKAGE}-1.2.3.tgz`);
  assert.equal(descriptor.size, 903);
  assert.equal(descriptor.entryCount, 3);
  assert.match(descriptor.integrity ?? '', /^sha512-/);
  assert.deepEqual(calls[0], ['stage', 'download', STAGE_ID, '--json']);
});

test('download fails closed on a non-JSON or missing-envelope response', () => {
  const { runner } = fakeRunner({
    [`stage download ${STAGE_ID} --json`]: { stdout: 'downloaded ok\n', exitCode: 0 }
  });
  const adapter = createStageCliAdapter({ runner, executionMode: 'recorded' });
  assert.throws(() => adapter.download(STAGE_ID), RegistryReadUnavailableError);
});

test('download rejects a malformed Stage ID before any process call', () => {
  const { runner, calls } = fakeRunner({});
  const adapter = createStageCliAdapter({ runner, executionMode: 'recorded' });
  assert.throws(() => adapter.download('not a valid id'), IllegalStageUseError);
  assert.equal(calls.length, 0);
});

test('approve and reject require distinct opt-ins', () => {
  const { runner, calls } = fakeRunner({
    [`stage approve ${STAGE_ID}`]: { stdout: 'approved\n', exitCode: 0 }
  });
  const noWrites = createStageCliAdapter({ runner, executionMode: 'recorded' });
  assert.throws(() => noWrites.approve(STAGE_ID, APPROVAL), StageActionFailedError);

  const writesOnly = createStageCliAdapter({
    runner,
    executionMode: 'recorded',
    allowWrites: true,
    disposablePackages: [PACKAGE]
  });
  assert.deepEqual(writesOnly.approve(STAGE_ID, APPROVAL), { stageId: STAGE_ID });
  assert.throws(() => writesOnly.reject(STAGE_ID), StageActionFailedError);

  const full = createStageCliAdapter({
    runner,
    executionMode: 'recorded',
    allowWrites: true,
    disposableReject: true,
    disposablePackages: [PACKAGE]
  });
  const rejectRunner = fakeRunner({
    [`stage view ${STAGE_ID} --json`]: {
      stdout: JSON.stringify({ stageId: STAGE_ID, packageName: PACKAGE, packageVersion: '1.2.3' }),
      exitCode: 0
    },
    [`stage reject ${STAGE_ID}`]: { stdout: 'rejected\n', exitCode: 0 }
  });
  const fullWithRunner = createStageCliAdapter({
    runner: rejectRunner.runner,
    executionMode: 'recorded',
    allowWrites: true,
    disposableReject: true,
    disposablePackages: [PACKAGE]
  });
  assert.deepEqual(fullWithRunner.reject(STAGE_ID), { stageId: STAGE_ID });
  assert.equal(typeof full.reject, 'function');
  assert.ok(calls.length >= 1);
});

test('secret-bearing argv and environment are blocked before process creation', () => {
  const { runner, calls } = fakeRunner({});
  const adapter = createStageCliAdapter({
    runner,
    executionMode: 'recorded',
    env: { NPM_TOKEN: 'ghp_supersecretvalue' }
  });
  assert.throws(() => adapter.list({}), StageActionFailedError);
  assert.equal(calls.length, 0);

  const clean = createStageCliAdapter({ runner, executionMode: 'recorded' });
  assert.throws(
    () => clean.inspect('ghp_supersecretvalue'),
    IllegalStageUseError
  );
  assert.equal(calls.length, 0);
});

test('evidence label reflects the runner mode without implying authentication', () => {
  const { runner } = fakeRunner({});
  const recorded = createStageCliAdapter({ runner, executionMode: 'recorded' });
  const realLocal = createStageCliAdapter({ runner, executionMode: 'real-local' });
  assert.equal(recorded.executionMode, 'recorded');
  assert.equal(realLocal.executionMode, 'real-local');
});
