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
import type { StageFacts } from '../../src/stage-approve-guard.js';

const FACTS: StageFacts = Object.freeze({
  stageId: 'stage-abc-1234',
  packageName: '@ianwusb/npm-passkey-smoke',
  version: '0.0.2'
});
const ARGV = ['stage', 'approve', FACTS.stageId] as const;
const BYTES = 'staged-tarball-bytes';

function digest(value: string): string {
  return \`sha256:\${createHash('sha256').update(value).digest('hex')}\`;
}

function request(overrides: Partial<WriteArgvRequest> = {}): WriteArgvRequest {
  return {
    runId: 'run-1',
    operationId: 'approve-1',
    catalogId: 'npm-stage-approve',
    packageName: FACTS.packageName,
    attempt: 1,
    expectedDigest: digest(BYTES),
    expectedVersion: FACTS.version,
    ...overrides
  };
}

function withArtifact(run: (artifactPath: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'stage-approve-preflight-'));
  try {
    const artifactPath = join(dir, 'candidate.tgz');
    writeFileSync(artifactPath, BYTES);
    run(artifactPath);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function probeFor(artifactPath: string, overrides: {
  facts?: Partial<StageFacts>;
  downloaded?: Partial<ReturnType<StageApproveProbe['download']>>;
} = {}): StageApproveProbe {
  return {
    inspect: () => ({ ...FACTS, ...overrides.facts }),
    download: () => ({
      stageId: FACTS.stageId,
      packageName: FACTS.packageName,
      version: FACTS.version,
      artifactPath,
      ...overrides.downloaded
    })
  };
}

test('matching Stage facts and downloaded bytes pass the final preflight', () => {
  withArtifact((artifactPath) => {
    const calls: string[] = [];
    const probe = probeFor(artifactPath);
    const check = createStageApprovePreWriteCheck({
      inspect: (stageId) => { calls.push(\`view:\${stageId}\`); return probe.inspect(stageId); },
      download: (stageId) => { calls.push(\`download:\${stageId}\`); return probe.download(stageId); }
    });
    assert.deepEqual(check(request(), ARGV), { ok: true });
    assert.deepEqual(calls, ['view:stage-abc-1234', 'download:stage-abc-1234']);
  });
});

test('an absent real probe fails closed', () => {
  const verdict = createStageApprovePreWriteCheck()(request(), ARGV);
  assert.equal(verdict.ok, false);
  if (!verdict.ok) assert.match(verdict.detail, /probe are not configured/);
});

test('only the npm-stage-approve catalog and exact stage approve argv are accepted', () => {
  const check = createStageApprovePreWriteCheck(probeFor('/unused.tgz'));
  assert.equal(check(request({ catalogId: 'npm-publish' }), ARGV).ok, false);
  assert.equal(check(request(), ['publish']).ok, false);
  assert.equal(check(request(), ['stage', 'approve', FACTS.stageId, '--force']).ok, false);
});

test('approved package, manifest version and candidate digest are mandatory', () => {
  const check = createStageApprovePreWriteCheck(probeFor('/unused.tgz'));
  assert.equal(check(request({ packageName: undefined }), ARGV).ok, false);
  assert.equal(check(request({ expectedVersion: undefined }), ARGV).ok, false);
  assert.equal(check(request({ expectedDigest: undefined }), ARGV).ok, false);
});

test('Stage ID, package and version from both read paths must agree with approval', () => {
  withArtifact((artifactPath) => {
    const wrongStage = createStageApprovePreWriteCheck(probeFor(artifactPath, {
      facts: { stageId: 'stage-other-1234' }
    }))(request(), ARGV);
    assert.equal(wrongStage.ok, false);

    const wrongPackage = createStageApprovePreWriteCheck(probeFor(artifactPath, {
      facts: { packageName: '@ianwusb/other' }
    }))(request(), ARGV);
    assert.equal(wrongPackage.ok, false);

    const wrongManifestVersion = createStageApprovePreWriteCheck(probeFor(artifactPath, {
      downloaded: { version: '9.9.9' }
    }))(request(), ARGV);
    assert.equal(wrongManifestVersion.ok, false);

    const wrongStageArtifact = createStageApprovePreWriteCheck(probeFor(artifactPath, {
      downloaded: { stageId: 'stage-other-1234' }
    }))(request(), ARGV);
    assert.equal(wrongStageArtifact.ok, false);
  });
});

test('a candidate tarball whose bytes differ from the approved digest is refused', () => {
  withArtifact((artifactPath) => {
    const verdict = createStageApprovePreWriteCheck(probeFor(artifactPath))(
      request({ expectedDigest: digest('different-bytes') }),
      ARGV
    );
    assert.equal(verdict.ok, false);
    if (!verdict.ok) assert.match(verdict.detail, /DIGEST_MISMATCH/);
  });
});

test('probe exceptions are redacted into a fail-closed refusal', () => {
  const check = createStageApprovePreWriteCheck({
    inspect: () => { throw new Error('sensitive underlying output'); },
    download: () => { throw new Error('must not run'); }
  });
  const verdict = check(request(), ARGV);
  assert.equal(verdict.ok, false);
  if (!verdict.ok) {
    assert.match(verdict.detail, /unavailable/);
    assert.ok(!verdict.detail.includes('sensitive underlying output'));
  }
});
