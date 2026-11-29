// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { COMMANDS, routeCommand, type RouteContext } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { NPM_COMMAND_CATALOG } from '../../src/npm-exec.js';
import { createPublishRouteContext, type PublishRequestOverride } from '../../src/publish-edge.js';
import type { StagePublishWorkflowRequest } from '../../src/stage-workflow.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';
import {
  createStrictRegistryBoundary,
  createStrictStageBoundary,
  FakeStageClock
} from '../fakes/strict-stage-boundaries.js';
import {
  ACCOUNT,
  freezeCandidate,
  MANIFEST_HASH,
  NPM_VERSION,
  PACKAGE_NAME,
  PACKAGE_VERSION,
  PLACEHOLDER_EVIDENCE,
  REGISTRY_URL,
  STAGE_EVIDENCE
} from '../fakes/stage-workflow-fixture.js';

const PACKAGE_DIR = '/fixture/publish-security/pkg';

function assertNoSentinels(text: string): void {
  for (const [label, sentinel] of Object.entries(TEST_SENTINELS)) {
    assert.ok(!text.includes(sentinel), `${label} sentinel leaked`);
  }
}

function fullRequest(options: { defaultWriteBoundaries?: boolean } = {}): PublishRequestOverride {
  const fixture = freezeCandidate();
  return {
    runId: 'run-publish-security',
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    registryUrl: REGISTRY_URL,
    account: ACCOUNT,
    targetNpmVersion: NPM_VERSION,
    manifestHash: MANIFEST_HASH,
    candidate: fixture.candidate,
    approvedDigest: fixture.candidate.digest,
    boundaries: options.defaultWriteBoundaries === true
      ? { fs: fixture.fs }
      : {
        stage: createStrictStageBoundary({ defaultReadDigest: fixture.candidate.digest }),
        registry: createStrictRegistryBoundary({
          defaultMetadata: { version: PACKAGE_VERSION, distTags: { latest: PACKAGE_VERSION } },
          defaultTarballHex: fixture.candidate.digest.slice('sha256:'.length)
        }),
        fs: fixture.fs,
        clock: new FakeStageClock()
      },
    publishPathEvidence: [STAGE_EVIDENCE],
    firstStagePublish: false
  };
}

test('security: sentinel-bearing argv is rejected before any boundary with redaction', () => {
  for (const mode of ['bootstrap', 'stage', 'direct'] as const) {
    for (const sentinel of Object.values(TEST_SENTINELS)) {
      const calls: string[] = [];
      const context = createPublishRouteContext(['publish', mode, `/fixture/${sentinel}`], { calls });
      assert.equal(context.publishResult, undefined);
      assert.equal(context.publishInputsExitCode, EXIT_CODES.policyBlock);
      assert.match(context.publishInputsError ?? '', /\[REDACTED\]/);
      assert.deepEqual(calls, []);
      const routed = routeCommand(['publish', mode, `/fixture/${sentinel}`], context);
      assert.equal(routed.exitCode, EXIT_CODES.policyBlock);
      assertNoSentinels(routed.stdout + routed.stderr);
    }
  }
});

test('security: sentinel-bearing injected string fields are rejected before any boundary', () => {
  const fields: Array<keyof StagePublishWorkflowRequest> = [
    'runId', 'packageName', 'packageVersion', 'registryUrl', 'account', 'targetNpmVersion',
    'manifestHash', 'approvedDigest'
  ];
  for (const field of fields) {
    const calls: string[] = [];
    const request = fullRequest() as unknown as Record<string, unknown>;
    request[field] = TEST_SENTINELS.github;
    const context = createPublishRouteContext(['publish', 'stage', PACKAGE_DIR], {
      calls,
      request: request as Partial<StagePublishWorkflowRequest>
    });
    assert.equal(context.publishResult, undefined, String(field));
    assert.equal(context.publishInputsExitCode, EXIT_CODES.policyBlock, String(field));
    assert.deepEqual(calls, [], String(field));
    const routed = routeCommand(['publish', 'stage', PACKAGE_DIR], context);
    assertNoSentinels(routed.stdout + routed.stderr);
    assert.match(routed.stderr, /\[REDACTED\]/);
  }
});

test('security: sentinel-bearing evidence is rejected before the workflow boundary', () => {
  const cases: Array<{ label: string; patch: (request: PublishRequestOverride) => void }> = [
    {
      label: 'publishPathEvidence.evidenceSource',
      patch: (request) => {
        request.publishPathEvidence = [{ ...STAGE_EVIDENCE, evidenceSource: TEST_SENTINELS.openai }];
      }
    },
    {
      label: 'publishPathEvidence.testRecord',
      patch: (request) => {
        request.publishPathEvidence = [{ ...STAGE_EVIDENCE, testRecord: TEST_SENTINELS.aws }];
      }
    },
    {
      label: 'placeholderEvidence.consequence',
      patch: (request) => {
        request.firstStagePublish = true;
        request.placeholderEvidence = [{ ...PLACEHOLDER_EVIDENCE[0]!, consequence: TEST_SENTINELS.jwt }];
      }
    }
  ];
  for (const item of cases) {
    const calls: string[] = [];
    const request = fullRequest();
    item.patch(request);
    const context = createPublishRouteContext(['publish', 'bootstrap', PACKAGE_DIR], { calls, request });
    assert.equal(context.publishResult, undefined, item.label);
    assert.equal(context.publishInputsExitCode, EXIT_CODES.policyBlock, item.label);
    assert.deepEqual(calls, [], item.label);
    const routed = routeCommand(['publish', 'bootstrap', PACKAGE_DIR], context);
    assertNoSentinels(routed.stdout + routed.stderr);
    assert.match(routed.stderr, /\[REDACTED\]/);
  }
});

test('security: default recording boundaries trap every write attempt and never reach a real process', () => {
  const calls: string[] = [];
  // No injected request: the public-CLI edge must build its own recording-only
  // candidate and trapping stage/registry boundaries.
  const bootstrap = createPublishRouteContext(['publish', 'bootstrap', PACKAGE_DIR], { calls });
  assert.equal(bootstrap.publishResult?.state, 'NEEDS_USER_ACTION');
  assert.equal(bootstrap.publishResult?.exitCode, EXIT_CODES.userActionRequired);
  assert.ok(!calls.some((call) => call.startsWith('stage.') || call.startsWith('registry.')), calls.join(','));
  assert.match(bootstrap.publishResult?.message ?? '', /PLACEHOLDER GATE UNVERIFIED/);

  // With all gates injected as verified, the DEFAULT trapping stage boundary is
  // reached exactly once and converts the outcome to UNKNOWN_OUTCOME; no real
  // npm publish, registry write, or child process is possible.
  const request = fullRequest({ defaultWriteBoundaries: true });
  request.placeholderEvidence = PLACEHOLDER_EVIDENCE;
  request.confirmations = { placeholderConsequence: true };
  request.firstStagePublish = true;
  const stageCalls: string[] = [];
  const trapped = createPublishRouteContext(['publish', 'bootstrap', PACKAGE_DIR], {
    calls: stageCalls,
    request
  });
  assert.equal(trapped.publishResult?.state, 'UNKNOWN_OUTCOME');
  assert.equal(trapped.publishResult?.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(stageCalls.filter((call) => call === 'stage.publish').length, 1, stageCalls.join(','));
  const routed = routeCommand(['publish', 'bootstrap', PACKAGE_DIR], trapped);
  assert.match(routed.stdout, /realWrite=NONE/);
  assert.match(routed.stdout, /no real npm publish|no real .*write/i);
  assertNoSentinels(routed.stdout + routed.stderr);
});

test('security: the recording edge and pure routes contain no process, network, or real publish execution path', () => {
  const publishSource = readFileSync(new URL('../../src/publish-edge.ts', import.meta.url), 'utf8');
  const sources = [
    publishSource,
    readFileSync(new URL('../../src/commands.ts', import.meta.url), 'utf8'),
    readFileSync(new URL('../../src/cli.ts', import.meta.url), 'utf8')
  ].join('\n');
  for (const forbidden of [
    'spawn(', 'execFile(', 'fetch(', 'https.request(', 'http.request(',
    'net.connect(', 'child_process', 'createWriteStream('
  ]) {
    assert.ok(!sources.includes(forbidden), `unexpected side-effect surface: ${forbidden}`);
  }
  // The managed npm-exec route in commands.ts is pre-existing C-5 code; the new
  // publish edge itself must not reach any process or native npm executor.
  for (const forbidden of ['npmProcessRunner', 'runNpmExec(']) {
    assert.ok(!publishSource.includes(forbidden), `publish edge reached a process surface: ${forbidden}`);
  }
  for (const command of COMMANDS) {
    if (!command.name.startsWith('publish ')) continue;
    assert.equal(command.status, 'available', command.name);
    assert.doesNotMatch(command.effects, /real (npm|Registry) write/i, command.name);
  }
  for (const id of ['npm-publish', 'npm-stage-list', 'npm-stage-approve']) {
    const entry = NPM_COMMAND_CATALOG.find((candidate) => candidate.id === id);
    assert.equal(entry?.status, 'unsupported', id);
  }
});

test('security: help and error output never echo the package directory or injected field values', () => {
  const calls: string[] = [];
  const context: RouteContext = createPublishRouteContext(['publish', 'direct', PACKAGE_DIR], { calls });
  const routed = routeCommand(['publish', 'direct', PACKAGE_DIR], context);
  assert.equal(routed.exitCode, EXIT_CODES.userActionRequired);
  assert.ok(!routed.stdout.includes(PACKAGE_DIR));
  assert.ok(!routed.stderr.includes(PACKAGE_DIR));
  assert.match(routed.stdout, /state=NEEDS_USER_ACTION/);
  assert.match(routed.stdout, /realWrite=NONE/);
  assertNoSentinels(routed.stdout + routed.stderr);
});
