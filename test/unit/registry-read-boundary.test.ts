// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  RegistryReadbackUnavailableError,
  createReadOnlyRegistryBoundary,
  createRecordedRegistryBoundary
} from '../../src/registry-read-boundary.js';
import type { NpmProcessCall, NpmProcessResult, NpmProcessRunner } from '../../src/npm-exec.js';
import type { RegistryReconcileQuery } from '../../src/scheduler.js';

const SRI_OK = `sha512-${Buffer.from('a'.repeat(64)).toString('base64')}`;
const SRI_OTHER = `sha512-${Buffer.from('b'.repeat(64)).toString('base64')}`;

function query(overrides: Partial<RegistryReconcileQuery> = {}): RegistryReconcileQuery {
  return {
    runId: 'run-x',
    operationId: 'op-1',
    packageName: '@scope/pkg',
    catalogId: 'npm-view-version',
    ...overrides
  };
}

interface ScriptedRunner {
  readonly runner: NpmProcessRunner;
  readonly calls: NpmProcessCall[];
}

/**
 * A read-only fake that answers `npm view <pkg> dist-tags` and
 * `npm view <pkg>@<ver> dist.integrity`. It refuses any launcher other than the
 * pty-stub contract so the test proves the boundary never claims a real write.
 */
function scriptedRunner(map: {
  distTags?: NpmProcessResult;
  integrity?: NpmProcessResult;
}): ScriptedRunner {
  const calls: NpmProcessCall[] = [];
  const runner: NpmProcessRunner = (args, env, options) => {
    calls.push({ command: 'npm', args: [...args], env: { ...env }, options });
    assert.equal(options.globalConfigAccess, 'none');
    assert.equal(options.configMutation, 'forbidden');
    assert.equal(options.launcher.kind, 'pty-stub');
    if (args[2] === 'dist-tags') {
      return map.distTags ?? { stdout: JSON.stringify({ latest: '1.2.3' }), stderr: '', exitCode: 0 };
    }
    if (args[2] === 'dist.integrity') {
      return map.integrity ?? { stdout: JSON.stringify(SRI_OK), stderr: '', exitCode: 0 };
    }
    throw new Error(`unexpected argv ${JSON.stringify(args)}`);
  };
  return { runner, calls };
}

test('read-only boundary verifies an applied write when the SRI digest matches', () => {
  const { runner, calls } = scriptedRunner({});
  const boundary = createReadOnlyRegistryBoundary({ runner, executionMode: 'recorded' });
  const verdict = boundary.reconcile(query({ expectedDigest: SRI_OK }));
  assert.deepEqual(verdict, { applied: true, digestMatch: true, observedDigest: SRI_OK });
  assert.equal(calls.length, 2, 'reads dist-tags then integrity, nothing more');
  assert.deepEqual(calls.map((call) => call.args), [
    ['view', '@scope/pkg', 'dist-tags', '--json'],
    ['view', '@scope/pkg@1.2.3', 'dist.integrity', '--json']
  ]);
});

test('read-only boundary reports a digest mismatch when the SRI digest differs', () => {
  const { runner } = scriptedRunner({ integrity: { stdout: JSON.stringify(SRI_OTHER), stderr: '', exitCode: 0 } });
  const boundary = createReadOnlyRegistryBoundary({ runner, executionMode: 'recorded' });
  const verdict = boundary.reconcile(query({ expectedDigest: SRI_OK }));
  assert.deepEqual(verdict, { applied: true, digestMatch: false, observedDigest: SRI_OTHER });
});

test('read-only boundary treats a not-found package as not-applied (safe to re-execute)', () => {
  const { runner } = scriptedRunner({
    distTags: { stdout: '', stderr: 'npm error code E404\nnpm error 404 Not Found', exitCode: 1 }
  });
  const boundary = createReadOnlyRegistryBoundary({ runner, executionMode: 'recorded' });
  assert.deepEqual(boundary.reconcile(query()), { applied: false });
});

test('read-only boundary reports applied with no digest check when no approved digest exists', () => {
  const { runner } = scriptedRunner({});
  const boundary = createReadOnlyRegistryBoundary({ runner, executionMode: 'recorded' });
  const verdict = boundary.reconcile(query());
  assert.equal(verdict.applied, true);
  if (verdict.applied) assert.equal(verdict.digestMatch, true);
});

test('read-only boundary refuses a non registry-reads catalog id (fail-closed)', () => {
  const { runner, calls } = scriptedRunner({});
  const boundary = createReadOnlyRegistryBoundary({ runner, executionMode: 'recorded' });
  assert.throws(() => boundary.reconcile(query({ catalogId: 'npm-publish' })), RegistryReadbackUnavailableError);
  assert.equal(calls.length, 0, 'a write catalog id must never reach the read-back runner');
});

test('read-only boundary refuses a non-comparable approved digest instead of guessing', () => {
  const { runner } = scriptedRunner({});
  const boundary = createReadOnlyRegistryBoundary({ runner, executionMode: 'recorded' });
  assert.throws(
    () => boundary.reconcile(query({ expectedDigest: `sha256:${'c'.repeat(64)}` })),
    RegistryReadbackUnavailableError
  );
});

test('read-only boundary surfaces unavailable when the child gives no usable output', () => {
  const { runner } = scriptedRunner({ distTags: { stdout: '', stderr: '', exitCode: 0 } });
  const boundary = createReadOnlyRegistryBoundary({ runner, executionMode: 'recorded' });
  assert.throws(() => boundary.reconcile(query()), RegistryReadbackUnavailableError);

  const broken = scriptedRunner({ distTags: { stdout: 'not json', stderr: '', exitCode: 0 } });
  const boundary2 = createReadOnlyRegistryBoundary({ runner: broken.runner, executionMode: 'recorded' });
  assert.throws(() => boundary2.reconcile(query()), RegistryReadbackUnavailableError);
});

test('read-only boundary rejects a secret-bearing package name before any process call', () => {
  const { runner, calls } = scriptedRunner({});
  const boundary = createReadOnlyRegistryBoundary({ runner, executionMode: 'recorded' });
  // `@scope/ghp_...` is a structurally valid package name but carries a secret sentinel.
  assert.throws(
    () => boundary.reconcile(query({ packageName: '@scope/ghp_abcdefTOKEN' })),
    RegistryReadbackUnavailableError
  );
  assert.equal(calls.length, 0);
});

test('recorded boundary returns seeded verdicts and throws for unavailable operations', () => {
  const boundary = createRecordedRegistryBoundary({
    verdicts: { 'op-verified': { applied: true, digestMatch: true, observedDigest: SRI_OK } },
    unavailable: ['op-down']
  });
  assert.deepEqual(boundary.reconcile(query({ operationId: 'op-verified' })), {
    applied: true,
    digestMatch: true,
    observedDigest: SRI_OK
  });
  assert.deepEqual(boundary.reconcile(query({ operationId: 'op-unknown' })), { applied: false });
  assert.throws(() => boundary.reconcile(query({ operationId: 'op-down' })), RegistryReadbackUnavailableError);
  assert.deepEqual(boundary.calls.map((call) => call.operationId), ['op-verified', 'op-unknown', 'op-down']);
});

function withArtifact(content: string, run: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'reconcile-artifact-'));
  try {
    const path = join(dir, 'artifact.tgz');
    writeFileSync(path, content);
    run(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a hex approval is answered from the real artifact bytes instead of being refused', () => {
  const content = 'exact-tarball-bytes';
  const approved = `sha256:${createHash('sha256').update(Buffer.from(content)).digest('hex')}`;
  withArtifact(content, (artifactPath) => {
    const { runner } = scriptedRunner({});
    const boundary = createReadOnlyRegistryBoundary({
      runner,
      executionMode: 'recorded',
      artifactPath: () => artifactPath
    });
    const verdict = boundary.reconcile(query({ expectedDigest: approved }));
    assert.equal(verdict.applied, true);
    if (verdict.applied) assert.equal(verdict.digestMatch, true);
  });
});

test('a hex approval against different bytes reports a mismatch, never a match', () => {
  withArtifact('the-bytes-on-disk', (artifactPath) => {
    const { runner } = scriptedRunner({});
    const boundary = createReadOnlyRegistryBoundary({
      runner,
      executionMode: 'recorded',
      artifactPath: () => artifactPath
    });
    const verdict = boundary.reconcile(query({ expectedDigest: `sha256:${'d'.repeat(64)}` }));
    assert.equal(verdict.applied, true);
    if (verdict.applied) assert.equal(verdict.digestMatch, false);
  });
});

test('an unreadable artifact becomes registry-unavailable, not a verdict', () => {
  const { runner } = scriptedRunner({});
  const boundary = createReadOnlyRegistryBoundary({
    runner,
    executionMode: 'recorded',
    artifactPath: () => join(tmpdir(), 'missing-reconcile-artifact.tgz')
  });
  assert.throws(
    () => boundary.reconcile(query({ expectedDigest: `sha256:${'e'.repeat(64)}` })),
    RegistryReadbackUnavailableError
  );
});
