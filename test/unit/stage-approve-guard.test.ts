// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { verifyStageBeforeApprove, type ApproveExpectation, type StageFacts } from '../../src/stage-approve-guard.js';

const FACTS: StageFacts = Object.freeze({
  stageId: 'stage-abc-123',
  packageName: '@ianwusb/npm-passkey-smoke',
  version: '0.0.2'
});

function expectation(overrides: Partial<ApproveExpectation> = {}): ApproveExpectation {
  return {
    stageId: FACTS.stageId,
    packageName: FACTS.packageName,
    ...overrides
  };
}

function withArtifact(content: string, run: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'approve-guard-'));
  try {
    const path = join(dir, 'candidate.tgz');
    writeFileSync(path, content);
    run(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function digestOf(content: string): string {
  return `sha256:${createHash('sha256').update(Buffer.from(content)).digest('hex')}`;
}

test('matching stage, package and version pass with no digest pinned', () => {
  assert.deepEqual(verifyStageBeforeApprove(FACTS, expectation()), { ok: true, digestChecked: false });
});

test('a matching pinned digest passes and reports that it was checked', () => {
  withArtifact('candidate-bytes', (artifactPath) => {
    const outcome = verifyStageBeforeApprove(
      FACTS,
      expectation({ candidateDigest: digestOf('candidate-bytes') }),
      artifactPath
    );
    assert.deepEqual(outcome, { ok: true, digestChecked: true });
  });
});

test('wrong stage id, package or version are refused by name', () => {
  const stage = verifyStageBeforeApprove(FACTS, expectation({ stageId: 'stage-other' }));
  assert.equal(stage.ok, false);
  if (!stage.ok) assert.equal(stage.code, 'STAGE_MISMATCH');

  const pkg = verifyStageBeforeApprove(FACTS, expectation({ packageName: '@ianwusb/other' }));
  assert.equal(pkg.ok, false);
  if (!pkg.ok) assert.equal(pkg.code, 'PACKAGE_MISMATCH');

  const version = verifyStageBeforeApprove(FACTS, expectation({ version: '9.9.9' }));
  assert.equal(version.ok, false);
  if (!version.ok) assert.equal(version.code, 'VERSION_MISMATCH');
});

test('a pinned digest against different bytes is a mismatch, never a pass', () => {
  withArtifact('bytes-on-disk', (artifactPath) => {
    const outcome = verifyStageBeforeApprove(
      FACTS,
      expectation({ candidateDigest: digestOf('something-else') }),
      artifactPath
    );
    assert.equal(outcome.ok, false);
    if (!outcome.ok) assert.equal(outcome.code, 'DIGEST_MISMATCH');
  });
});

test('a pinned digest without an artifact is refused instead of assumed', () => {
  const outcome = verifyStageBeforeApprove(FACTS, expectation({ candidateDigest: digestOf('x') }));
  assert.equal(outcome.ok, false);
  if (!outcome.ok) assert.equal(outcome.code, 'DIGEST_UNAVAILABLE');
});

test('an unreadable artifact or unusable digest is refused, not passed', () => {
  const missing = verifyStageBeforeApprove(
    FACTS,
    expectation({ candidateDigest: digestOf('x') }),
    join(tmpdir(), 'definitely-missing-candidate.tgz')
  );
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.code, 'DIGEST_UNAVAILABLE');

  withArtifact('payload', (artifactPath) => {
    const badDigest = verifyStageBeforeApprove(
      FACTS,
      expectation({ candidateDigest: 'sha256:not-a-digest' }),
      artifactPath
    );
    assert.equal(badDigest.ok, false);
    if (!badDigest.ok) assert.equal(badDigest.code, 'DIGEST_UNAVAILABLE');
  });
});

test('refusal details never echo package content or throw', () => {
  withArtifact('secret-free', (artifactPath) => {
    const outcome = verifyStageBeforeApprove(
      FACTS,
      expectation({ candidateDigest: digestOf('other') }),
      artifactPath
    );
    assert.equal(outcome.ok, false);
    if (!outcome.ok) {
      assert.ok(!outcome.detail.includes('secret-free'));
      assert.ok(outcome.detail.length > 0);
    }
  });
});
