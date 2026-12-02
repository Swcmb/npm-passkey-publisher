// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  createStageApprovePreWriteCheck,
  type StageApproveProbe
} from '../../src/stage-approve-prewrite-check.js';
import type { WriteArgvRequest } from '../../src/human-gated-executor.js';

const STAGE_ID = '73a12f01-ac4c-4964-a686-8b4166b4d237';
const PACKAGE = '@ianwusb/npm-passkey-smoke';
const VERSION = '0.0.2';
const BYTES = 'staged-tarball-bytes';
const ARGV = ['stage', 'approve', STAGE_ID] as const;

const sha256 = (value: string): string => 'sha256:' + createHash('sha256').update(value).digest('hex');
const sha1 = (value: string): string => createHash('sha1').update(value).digest('hex');

function request(overrides: Partial<WriteArgvRequest> = {}): WriteArgvRequest {
  return {
    runId: 'run-1',
    operationId: 'approve-1',
    catalogId: 'npm-stage-approve',
    packageName: PACKAGE,
    attempt: 1,
    expectedDigest: sha256(BYTES),
    expectedVersion: VERSION,
    ...overrides
  };
}

function withArtifact(content: string, run: (artifactPath: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'stage-approve-preflight-'));
  try {
    const artifactPath = join(dir, 'candidate.tgz');
    writeFileSync(artifactPath, content);
    run(artifactPath);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function probe(overrides: Partial<ReturnType<StageApproveProbe['inspect']>> = {}): StageApproveProbe {
  return {
    inspect: () => ({
      stageId: STAGE_ID,
      packageName: PACKAGE,
      version: VERSION,
      shasum: sha1(BYTES),
      ...overrides
    })
  };
}

function checkFor(artifactPath: string | undefined, probeOverride: StageApproveProbe = probe()) {
  return createStageApprovePreWriteCheck({
    probe: probeOverride,
    artifactPath: () => artifactPath
  });
}

test('matching Stage facts, approved digest and staged shasum pass', () => {
  withArtifact(BYTES, (artifactPath) => {
    assert.deepEqual(checkFor(artifactPath)(request(), ARGV), { ok: true });
  });
});

test('an absent probe or artifact refuses instead of assuming', () => {
  const noProbe = createStageApprovePreWriteCheck()(request(), ARGV);
  assert.equal(noProbe.ok, false);
  if (!noProbe.ok) assert.match(noProbe.detail, /probe adapter are not configured/);

  withArtifact(BYTES, () => {
    const noArtifact = createStageApprovePreWriteCheck({ probe: probe() })(request(), ARGV);
    assert.equal(noArtifact.ok, false);
    if (!noArtifact.ok) assert.match(noArtifact.detail, /no local candidate artifact/);
  });
});

test('only the stage-approve catalog and exact argv are accepted', () => {
  withArtifact(BYTES, (artifactPath) => {
    const check = checkFor(artifactPath);
    assert.equal(check(request({ catalogId: 'npm-publish' }), ARGV).ok, false);
    assert.equal(check(request(), ['publish']).ok, false);
    assert.equal(check(request(), ['stage', 'approve', STAGE_ID, '--force']).ok, false);
  });
});

test('approved package, manifest version and candidate digest are mandatory', () => {
  withArtifact(BYTES, (artifactPath) => {
    const check = checkFor(artifactPath);
    assert.equal(check(request({ packageName: undefined }), ARGV).ok, false);
    assert.equal(check(request({ expectedVersion: undefined }), ARGV).ok, false);
    assert.equal(check(request({ expectedDigest: undefined }), ARGV).ok, false);
  });
});

test('a different Stage id, package or version is refused', () => {
  withArtifact(BYTES, (artifactPath) => {
    const wrongStage = checkFor(artifactPath, probe({ stageId: 'other-stage-id' }))(request(), ARGV);
    assert.equal(wrongStage.ok, false);

    const wrongPackage = checkFor(artifactPath, probe({ packageName: '@ianwusb/other' }))(request(), ARGV);
    assert.equal(wrongPackage.ok, false);

    const wrongVersion = checkFor(artifactPath, probe({ version: '9.9.9' }))(request(), ARGV);
    assert.equal(wrongVersion.ok, false);
  });
});

test('an approved digest that does not match the local bytes is refused', () => {
  withArtifact(BYTES, (artifactPath) => {
    const check = checkFor(artifactPath);
    const verdict = check(request({ expectedDigest: sha256('some-other-bytes') }), ARGV);
    assert.equal(verdict.ok, false);
    if (!verdict.ok) assert.match(verdict.detail, /DIGEST_MISMATCH/);
  });
});

test('a staged shasum that does not match the local bytes is refused', () => {
  withArtifact(BYTES, (artifactPath) => {
    // Approved digest matches the local file, but the Registry staged other bytes.
    const check = checkFor(artifactPath, probe({ shasum: sha1('bytes-the-registry-actually-staged') }));
    const verdict = check(request(), ARGV);
    assert.equal(verdict.ok, false);
    if (!verdict.ok) assert.match(verdict.detail, /staged shasum/);
  });
});

test('an unreadable artifact or failing probe refuses', () => {
  const missing = checkFor(join(tmpdir(), 'definitely-missing-candidate.tgz'))(request(), ARGV);
  assert.equal(missing.ok, false);

  withArtifact(BYTES, (artifactPath) => {
    const throwing: StageApproveProbe = {
      inspect: () => { throw new Error('stage view failed'); }
    };
    const verdict = checkFor(artifactPath, throwing)(request(), ARGV);
    assert.equal(verdict.ok, false);
    if (!verdict.ok) assert.match(verdict.detail, /Stage facts are unavailable/);
  });
});
