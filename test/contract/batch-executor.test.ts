// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Contract tests for the bounded batch executor. Every runner here is an
 * injected stand-in: no real npm process, Registry call or authenticated write.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createCatalogNpmExecutor } from '../../src/batch-executor.js';
import type { NpmProcessRunner } from '../../src/npm-exec.js';
import type { ExecuteRequest } from '../../src/scheduler.js';

function request(catalogId: string, packageName?: string): ExecuteRequest {
  return {
    runId: 'run-test',
    operationId: 'op-1',
    catalogId,
    ...(packageName === undefined ? {} : { packageName }),
    riskClass: 'read-only',
    attempt: 1
  };
}

function fakeRunner(
  calls: string[][],
  result: { stdout?: string; stderr?: string; exitCode?: number } = { stdout: 'ok\n', stderr: '', exitCode: 0 }
): NpmProcessRunner {
  return (args) => {
    calls.push([...args]);
    return result;
  };
}

test('executes supported read-only batchable shapes through the injected runner', async () => {
  const calls: string[][] = [];
  const executor = createCatalogNpmExecutor({ runner: fakeRunner(calls), executionMode: 'recorded' });
  const result = await executor.execute(request('npm-version'));
  assert.equal(result.outcome, 'succeeded');
  assert.deepEqual(calls, [['--version']]);
  assert.match(result.summary ?? '', /ok/);
});

test('resolves the package placeholder for a view-version shape', async () => {
  const calls: string[][] = [];
  const executor = createCatalogNpmExecutor({ runner: fakeRunner(calls), executionMode: 'recorded' });
  const result = await executor.execute(request('npm-view-version', 'left-pad'));
  assert.equal(result.outcome, 'succeeded');
  assert.deepEqual(calls, [['view', 'left-pad', 'version']]);
});

test('blocks state-changing, destructive, unsupported and non-batchable shapes', async () => {
  const calls: string[][] = [];
  const executor = createCatalogNpmExecutor({ runner: fakeRunner(calls), executionMode: 'recorded' });
  for (const id of ['npm-publish', 'npm-unpublish', 'npm-profile', 'npm-view-dist-tags', 'npm-whoami']) {
    const result = await executor.execute(request(id, 'left-pad'));
    assert.equal(result.outcome, 'blockedByPolicy', `${id} must be blocked`);
  }
  assert.equal(calls.length, 0, 'no shape may reach the process boundary');
});

test('blocks a shape whose package placeholder is missing', async () => {
  const calls: string[][] = [];
  const executor = createCatalogNpmExecutor({ runner: fakeRunner(calls), executionMode: 'recorded' });
  const result = await executor.execute(request('npm-view-version'));
  assert.equal(result.outcome, 'blockedByPolicy');
  assert.equal(calls.length, 0);
});

test('converts runner exceptions and failed exec results into failed outcomes', async () => {
  const throwing: NpmProcessRunner = () => { throw new Error('runner blew up'); };
  const thrown = await createCatalogNpmExecutor({ runner: throwing, executionMode: 'recorded' })
    .execute(request('npm-version'));
  assert.equal(thrown.outcome, 'failed');
  assert.match(thrown.summary ?? '', /runner blew up/);

  const failing: NpmProcessRunner = () => ({ stderr: 'npm failed', exitCode: 1 });
  const failed = await createCatalogNpmExecutor({ runner: failing, executionMode: 'recorded' })
    .execute(request('npm-version'));
  assert.equal(failed.outcome, 'failed');
});
