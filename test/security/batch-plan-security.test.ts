// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  createBatchPlanRouteContext,
  type BatchPlanRouteContext
} from '../../src/batch-plan-edge.js';
import { routeCommand, type RouteResult } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import type { Manifest } from '../../src/manifest.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';

const ARGS = ['batch', 'plan', 'manifest.json'];
const MANIFEST_PATH = fileURLToPath(new URL('../fixtures/batch-plan/manifest.json', import.meta.url));
const fixtureText = readFileSync(MANIFEST_PATH, 'utf8');
const fixtureManifest = JSON.parse(fixtureText) as Manifest;

function assertNoSentinels(sinks: readonly string[]): void {
  const output = sinks.join('\n');
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    assert.ok(!output.includes(sentinel), `${label} sentinel reached a sink`);
  }
}

function routeWithText(text: string): { context: BatchPlanRouteContext; result: RouteResult } {
  const context = createBatchPlanRouteContext(ARGS, { readFile: () => text });
  return { context, result: routeCommand(ARGS, context) };
}

test('security: secret values and secret key names are rejected as redacted policy blocks', () => {
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    const text = JSON.stringify({
      ...fixtureManifest,
      review: { ...fixtureManifest.review, summary: sentinel }
    });
    const { context, result } = routeWithText(text);
    assert.equal(result.exitCode, EXIT_CODES.policyBlock, label);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /\[REDACTED\]/);
    assertNoSentinels([result.stdout, result.stderr, JSON.stringify(result), JSON.stringify(context)]);
    assert.deepEqual(context.calls, []);
  }

  const secretKeyText = JSON.stringify({
    ...fixtureManifest,
    review: { ...fixtureManifest.review, apiToken: 'plain-value-not-a-sentinel' }
  });
  const { context, result } = routeWithText(secretKeyText);
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /MANIFEST REJECTED/);
  assert.match(result.stderr, /\[REDACTED\]/);
  assert.ok(!result.stderr.includes('plain-value-not-a-sentinel'));
  assert.deepEqual(context.calls, []);
});

test('security: edge never forwards secret-bearing manifest text to any sink', () => {
  const secretText = JSON.stringify({
    ...fixtureManifest,
    review: { ...fixtureManifest.review, summary: TEST_SENTINELS.jwt }
  });
  let handedOff: string | undefined;
  const context = createBatchPlanRouteContext(ARGS, {
    readFile: () => {
      handedOff = secretText;
      return secretText;
    }
  });
  const result = routeCommand(ARGS, context);
  assert.equal(handedOff, secretText, 'the injected reader delivered text locally');
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(result.stdout, '');
  assertNoSentinels([
    result.stdout,
    result.stderr,
    JSON.stringify(context.batchPlanInputs ?? {}),
    JSON.stringify(context.batchPlanInputsError ?? ''),
    JSON.stringify(context.calls ?? [])
  ]);
  assert.equal(context.batchPlanInputs, undefined);

  const safeContext = createBatchPlanRouteContext(ARGS, { readFile: () => fixtureText });
  assert.ok(safeContext.batchPlanInputs);
  assert.deepEqual(safeContext.batchPlanInputs.manifest, fixtureManifest);
  assert.ok(!JSON.stringify(safeContext).includes(fixtureText), 'raw manifest text is not forwarded');
  assert.deepEqual(safeContext.calls, []);
});

test('security: edge and routing source contain no process, network, or write boundary', () => {
  const source = [
    readFileSync(new URL('../../src/batch-plan-edge.ts', import.meta.url), 'utf8'),
    readFileSync(new URL('../../src/commands.ts', import.meta.url), 'utf8')
  ].join('\n');
  for (const forbidden of [
    'node:child_process',
    'spawn(',
    'execFile(',
    'fetch(',
    'writeFile',
    'appendFile',
    'unlink',
    'mkdir'
  ]) {
    assert.ok(!source.includes(forbidden), `unexpected side-effect boundary: ${forbidden}`);
  }
});

test('security: recorded write-boundary calls stay empty on success and failure paths', () => {
  const cases: Array<{ text: string; exitCode: number }> = [
    { text: fixtureText, exitCode: EXIT_CODES.success },
    { text: '{ invalid', exitCode: EXIT_CODES.usageError },
    {
      text: JSON.stringify({
        ...fixtureManifest,
        review: { ...fixtureManifest.review, summary: TEST_SENTINELS.openai }
      }),
      exitCode: EXIT_CODES.policyBlock
    }
  ];
  for (const { text, exitCode } of cases) {
    const { context, result } = routeWithText(text);
    assert.equal(result.exitCode, exitCode);
    assert.ok(context.calls);
    assert.deepEqual(context.calls, []);
  }
});
