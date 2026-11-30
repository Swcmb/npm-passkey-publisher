// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Contract tests for the bounded OIDC workflow writer and its edge opt-in.
 * All writes go through an injected recording boundary; no real fs mutation.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { routeCommand } from '../../src/commands.js';
import type { OidcWorkflowInput } from '../../src/oidc-workflow.js';
import { generateOidcWorkflow } from '../../src/oidc-workflow.js';
import {
  createRecordingWorkflowWriteBoundary,
  validateWorkflowTargetPath,
  writeGeneratedWorkflow,
  WORKFLOW_DIR,
  WORKFLOW_PATH_ENV,
  WORKFLOW_WRITE_ENV
} from '../../src/workflow-writer.js';
import {
  createWorkflowGenerateRouteContext,
  workflowWriteOptionsFromEnv
} from '../../src/workflow-edge.js';

const REVIEWED_ACTIONS = Object.freeze([
  { action: 'actions/checkout', sha: 'aaaaaaaaaabbbbbbbbbbccccccccccdddddddddd' },
  { action: 'actions/setup-node', sha: '0123456789abcdef0123456789abcdef01234567' }
]);
const INPUT: OidcWorkflowInput = Object.freeze({
  packageName: 'example-pkg',
  trigger: { event: 'push' as const, branch: 'main' },
  reviewedActions: REVIEWED_ACTIONS,
  registryScope: '@example-scope'
});
const TARGET = `${WORKFLOW_DIR}/stage-publish.yml`;
const ARGS = ['workflow', 'generate'] as const;

function generated(): { yaml: string; policy: { reviewedActions: typeof REVIEWED_ACTIONS } } {
  const result = generateOidcWorkflow(INPUT);
  if (!result.ok) throw new Error(result.error);
  return {
    yaml: result.workflow.yaml,
    policy: { reviewedActions: result.workflow.metadata.reviewedActions }
  };
}

test('target path validation accepts only safe .github/workflows/ filenames', () => {
  assert.equal(validateWorkflowTargetPath(TARGET), TARGET);
  assert.equal(validateWorkflowTargetPath(`${WORKFLOW_DIR}/publish.yaml`), `${WORKFLOW_DIR}/publish.yaml`);
  for (const bad of [
    '.github/workflows/../evil.yml',
    '.github/workflows/nested/evil.yml',
    '.github/workflows/evil.txt',
    `${WORKFLOW_DIR}/`,
    '/absolute/path.yml',
    '.github\\workflows\\evil.yml',
    'workflows/evil.yml'
  ]) {
    assert.equal(validateWorkflowTargetPath(bad), undefined, `should reject ${bad}`);
  }
});

test('default write is recording-only with zero filesystem mutation', () => {
  const calls: string[] = [];
  const boundary = createRecordingWorkflowWriteBoundary(calls);
  const result = writeGeneratedWorkflow(
    { ...generated(), targetPath: TARGET, allowWrite: false },
    boundary
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.mode, 'recorded');
  assert.equal(result.realWrite, 'NONE');
  assert.equal(result.manualGate, 'PENDING');
  assert.equal(result.state, 'generated-template-only');
  assert.equal(calls.length, 0, 'recording boundary must not record a write when disabled');
});

test('opt-in write records the bounded write and keeps the real gate PENDING', () => {
  const calls: string[] = [];
  const boundary = createRecordingWorkflowWriteBoundary(calls);
  const result = writeGeneratedWorkflow(
    { ...generated(), targetPath: TARGET, allowWrite: true },
    boundary
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.mode, 'written');
  assert.equal(result.realWrite, 'FILESYSTEM');
  assert.equal(result.manualGate, 'PENDING');
  assert.equal(result.state, 'generated-template-only');
  assert.equal(calls.length, 1);
  assert.match(calls[0] as string, /^write:\.github\/workflows\/stage-publish\.yml:/);
});

test('existing target is not overwritten without explicit opt-in', () => {
  const boundary = createRecordingWorkflowWriteBoundary();
  const existsBoundary = {
    ...boundary,
    exists: (): boolean => true
  };
  const blocked = writeGeneratedWorkflow(
    { ...generated(), targetPath: TARGET, allowWrite: true },
    existsBoundary
  );
  assert.equal(blocked.ok, false);
  if (blocked.ok) return;
  assert.equal(blocked.exitCode, EXIT_CODES.policyBlock);
  assert.match(blocked.error, /already exists/);

  const allowed = writeGeneratedWorkflow(
    { ...generated(), targetPath: TARGET, allowWrite: true, overwriteExisting: true },
    { ...boundary, exists: (): boolean => true }
  );
  assert.equal(allowed.ok, true);
});

test('writer re-checks policy and rejects a tampered template', () => {
  const boundary = createRecordingWorkflowWriteBoundary();
  const result = writeGeneratedWorkflow(
    {
      yaml: 'name: bad\nuses: actions/checkout@main\nsecrets: ${{{{ secrets.TOKEN }}}}\n',
      policy: { reviewedActions: REVIEWED_ACTIONS },
      targetPath: TARGET,
      allowWrite: true
    },
    boundary
  );
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.match(result.error, /POLICY BLOCK/);
});

test('workflow generate edge renders bounded write result when write is requested', () => {
  const calls: string[] = [];
  const context = createWorkflowGenerateRouteContext(ARGS, {
    input: INPUT,
    env: {},
    write: { targetPath: TARGET, boundary: createRecordingWorkflowWriteBoundary(calls) },
    allowWrite: true
  });
  const result = routeCommand(ARGS, context);
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /--- bounded workflow write ---/);
  assert.match(result.stdout, /write: state=generated-template-only mode=written realWrite=FILESYSTEM manualGate=PENDING/);
  assert.match(result.stdout, /write: path=\.github\/workflows\/stage-publish\.yml/);
  assert.match(result.stdout, /realOidcPublishGate: status=PENDING mode=manual/);
});

test('workflow generate edge keeps default no-write output unchanged', () => {
  const context = createWorkflowGenerateRouteContext(ARGS, { input: INPUT, env: {} });
  const result = routeCommand(ARGS, context);
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.doesNotMatch(result.stdout, /bounded workflow write/);
  assert.match(result.stdout, /realWrite=NONE/);
});

test('env gate helper reflects the explicit opt-in variables', () => {
  assert.deepEqual(workflowWriteOptionsFromEnv({}), { enabled: false, targetPath: '' });
  assert.deepEqual(
    workflowWriteOptionsFromEnv({ [WORKFLOW_WRITE_ENV]: '1', [WORKFLOW_PATH_ENV]: TARGET }),
    { enabled: true, targetPath: TARGET }
  );
  assert.deepEqual(
    workflowWriteOptionsFromEnv({ [WORKFLOW_WRITE_ENV]: '0', [WORKFLOW_PATH_ENV]: TARGET }),
    { enabled: false, targetPath: TARGET }
  );
});

