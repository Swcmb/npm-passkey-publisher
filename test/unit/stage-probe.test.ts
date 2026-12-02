// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  StageProbeUnavailableError,
  createNpmStageProbe,
  createRefusingStageProbe,
  parseStageViewJson
} from '../../src/stage-probe.js';
import type { NpmProcessCall, NpmProcessRunner } from '../../src/npm-exec.js';

/**
 * The fixture is the real npm 11.19.1 output captured from a live staged
 * package, so the parser is pinned to observed reality rather than a guess.
 */
const REAL_SAMPLE = JSON.stringify({
  id: '73a12f01-ac4c-4964-a686-8b4166b4d237',
  packageName: '@ianwusb/npm-passkey-smoke',
  version: '0.0.2',
  tag: 'latest',
  createdAt: '2026-12-02T08:25:52.686Z',
  actor: 'ianwusb',
  actorType: 'user',
  access: 'public',
  shasum: 'd0e785d006c6f7595c75a4538108ef1777852f10',
  status: 'validating'
});

function runnerWith(stdout: string, exitCode = 0): { runner: NpmProcessRunner; calls: NpmProcessCall[] } {
  const calls: NpmProcessCall[] = [];
  const runner: NpmProcessRunner = (args, env, options) => {
    calls.push({ command: 'npm', args: [...args], env: { ...env }, options });
    return { exitCode, stdout };
  };
  return { runner, calls };
}

test('parses the real npm stage view sample', () => {
  const sample = parseStageViewJson(REAL_SAMPLE);
  assert.deepEqual(sample, {
    stageId: '73a12f01-ac4c-4964-a686-8b4166b4d237',
    packageName: '@ianwusb/npm-passkey-smoke',
    version: '0.0.2',
    shasum: 'd0e785d006c6f7595c75a4538108ef1777852f10',
    status: 'validating'
  });
});

test('rejects a missing field, a wrong type and a non-SHA-1 shasum', () => {
  const dropVersion = JSON.parse(REAL_SAMPLE) as Record<string, unknown>;
  delete dropVersion['version'];
  assert.throws(() => parseStageViewJson(JSON.stringify(dropVersion)), StageProbeUnavailableError);

  const numericId = { ...JSON.parse(REAL_SAMPLE), id: 42 };
  assert.throws(() => parseStageViewJson(JSON.stringify(numericId)), StageProbeUnavailableError);

  const shortShasum = { ...JSON.parse(REAL_SAMPLE), shasum: 'abc123' };
  assert.throws(() => parseStageViewJson(JSON.stringify(shortShasum)), StageProbeUnavailableError);
});

test('rejects arrays, scalars, empty and malformed output', () => {
  for (const bad of ['[]', '"text"', '123', '', '   ', 'not json']) {
    assert.throws(() => parseStageViewJson(bad), StageProbeUnavailableError, `expected rejection for ${bad}`);
  }
});

test('rejects a secret-bearing field instead of echoing it', () => {
  const withSecret = { ...JSON.parse(REAL_SAMPLE), actor: 'ghp_abcdefghijklmnopqrstuvwxyz' };
  assert.throws(() => parseStageViewJson(JSON.stringify(withSecret)), /secret-shaped value/);
});

test('the probe reads exactly one stage with a read-only runner contract', () => {
  const { runner, calls } = runnerWith(REAL_SAMPLE);
  const probe = createNpmStageProbe({ runner });
  const sample = probe('73a12f01-ac4c-4964-a686-8b4166b4d237');
  assert.equal(sample.version, '0.0.2');
  assert.deepEqual(calls.map((call) => call.args), [
    ['stage', 'view', '73a12f01-ac4c-4964-a686-8b4166b4d237', '--json']
  ]);
  const options = calls[0]?.options;
  assert.equal(options?.globalConfigAccess, 'none');
  assert.equal(options?.configMutation, 'forbidden');
  assert.equal(options?.brokerAutomation.authAutomation, false);
});

test('a non-zero exit becomes unavailable, never an empty success', () => {
  const { runner } = runnerWith('', 1);
  assert.throws(() => createNpmStageProbe({ runner })('some-stage'), /exited 1/);
});

test('a malformed or secret-bearing stage id never reaches the runner', () => {
  const { runner, calls } = runnerWith(REAL_SAMPLE);
  const probe = createNpmStageProbe({ runner });
  assert.throws(() => probe(''), StageProbeUnavailableError);
  assert.throws(() => probe('bad\nid'), StageProbeUnavailableError);
  assert.throws(() => probe('ghp_abcdefghijklmnopqrstuvwxyz'), StageProbeUnavailableError);
  assert.equal(calls.length, 0);
});

test('secret-bearing environment is refused before the runner runs', () => {
  const { runner, calls } = runnerWith(REAL_SAMPLE);
  const probe = createNpmStageProbe({ runner, env: { NPM_TOKEN: 'ghp_secrettoken123' } });
  assert.throws(() => probe('some-stage'), /secret-bearing environment/);
  assert.equal(calls.length, 0);
});

test('the refusing probe blocks every call with its stated reason', () => {
  const probe = createRefusingStageProbe('no real stage probe is configured');
  assert.throws(() => probe('any-stage'), /no real stage probe is configured/);
});
