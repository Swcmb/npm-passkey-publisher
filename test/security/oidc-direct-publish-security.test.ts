// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkGeneratedWorkflow,
  generateOidcWorkflow,
  GENERATED_TEMPLATE_ONLY,
  REAL_OIDC_PUBLISH_GATE,
  type GeneratedOidcWorkflow,
  type OidcWorkflowInput
} from '../../src/oidc-workflow.js';
import { createWorkflowGenerateRouteContext } from '../../src/workflow-edge.js';
import { EXIT_CODES } from '../../src/exit-codes.js';

/**
 * P2 direct-publish is an EXPLICIT opt-in. These tests pin that direct mode
 * emits exactly one `npm publish --provenance`, keeps all eight other
 * least-privilege gates fail-closed, and NEVER claims a real publish ran.
 */
const REVIEWED = Object.freeze([
  { action: 'actions/checkout', sha: 'aaaaaaaaaabbbbbbbbbbccccccccccdddddddddd' },
  { action: 'actions/setup-node', sha: '0123456789abcdef0123456789abcdef01234567' }
]);

function directInput(overrides: Partial<OidcWorkflowInput> = {}): OidcWorkflowInput {
  return {
    packageName: 'example-pkg',
    trigger: { event: 'workflow_dispatch' },
    reviewedActions: REVIEWED,
    publishMode: 'direct',
    ...overrides
  };
}

function mustGenerate(input: unknown): GeneratedOidcWorkflow {
  const result = generateOidcWorkflow(input as OidcWorkflowInput);
  if (!result.ok) throw new Error(result.error);
  return result.workflow;
}

function checkDirect(yaml: string) {
  return checkGeneratedWorkflow(yaml, { reviewedActions: REVIEWED, publishMode: 'direct' });
}

test('direct mode emits exactly one npm publish --provenance and no stage publish', () => {
  const workflow = mustGenerate(directInput({ registryScope: '@scope' }));
  assert.equal(workflow.metadata.publishMode, 'direct');
  assert.equal(workflow.metadata.publishCommand, 'npm publish --provenance --access public');
  assert.match(workflow.yaml, /npm publish --provenance --access public/);
  assert.doesNotMatch(workflow.yaml, /npm stage publish/);
  assert.match(workflow.yaml, /name: direct-publish-oidc/);
});

test('direct workflow passes its own checker with all nine checks', () => {
  const workflow = mustGenerate(directInput());
  const result = checkDirect(workflow.yaml);
  assert.equal(result.ok, true);
  assert.equal(result.checks.length, 9);
  assert.deepEqual(result.checks.map((item) => item.id), [
    'structure', 'runner', 'permissions', 'actions', 'secrets',
    'publishStep', 'persistentToken', 'yamlSafety', 'sentinel'
  ]);
});

test('direct workflow stays generated-template-only with a PENDING/manual gate', () => {
  const workflow = mustGenerate(directInput());
  assert.equal(workflow.metadata.state, GENERATED_TEMPLATE_ONLY);
  assert.equal(workflow.metadata.persistentWriteToken, false);
  assert.equal(workflow.metadata.realOidcPublishGate.status, REAL_OIDC_PUBLISH_GATE.status);
  assert.equal(workflow.metadata.realOidcPublishGate.mode, 'manual');
  assert.doesNotMatch(workflow.yaml, /publish succeeded|oidc publish succeeded/i);
});

test('default generator is still stage-only (no opt-in means no direct publish)', () => {
  const workflow = mustGenerate({
    packageName: 'example-pkg',
    trigger: { event: 'workflow_dispatch' },
    reviewedActions: REVIEWED
  });
  assert.equal(workflow.metadata.publishMode, 'stage-only');
  assert.match(workflow.yaml, /npm stage publish --provenance/);
  assert.doesNotMatch(workflow.yaml, /npm publish --provenance/);
});

test('malformed publishMode fails closed', () => {
  const result = generateOidcWorkflow(directInput({ publishMode: 'bypass' as never }));
  assert.equal(result.ok, false);
  assert.equal(result.field, 'publishMode');
});

test('direct checker rejects a template with no provenance', () => {
  const workflow = mustGenerate(directInput());
  const mutated = workflow.yaml.replace('npm publish --provenance', 'npm publish');
  const result = checkDirect(mutated);
  assert.equal(result.ok, false);
  assert.equal(result.field, 'publishStep');
});

test('direct checker rejects a stage publish mixed into direct mode', () => {
  const workflow = mustGenerate(directInput());
  const mutated = workflow.yaml.replace(
    'npm publish --provenance',
    'npm stage publish --provenance && npm publish --provenance'
  );
  const result = checkDirect(mutated);
  assert.equal(result.ok, false);
  assert.equal(result.field, 'publishStep');
});

test('direct checker still rejects tokens, secrets and elevated permissions', () => {
  const workflow = mustGenerate(directInput());
  const withToken = workflow.yaml.replace('npm publish --provenance', 'NPM_TOKEN=abc npm publish --provenance');
  assert.equal(checkDirect(withToken).ok, false);
  const withWrite = workflow.yaml.replace('contents: read', 'contents: write');
  assert.equal(checkDirect(withWrite).ok, false);
});

test('direct template cannot pass the default stage-only checker', () => {
  const workflow = mustGenerate(directInput());
  const result = checkGeneratedWorkflow(workflow.yaml, { reviewedActions: REVIEWED });
  assert.equal(result.ok, false);
  assert.equal(result.field, 'publishStep');
});

test('CLI route propagates direct mode without claiming a real write', () => {
  const ctx = createWorkflowGenerateRouteContext(['workflow', 'generate'], {
    input: directInput()
  });
  const result = ctx.workflowResult;
  assert.ok(result !== undefined);
  assert.equal(result.publishMode, 'direct');
  assert.equal(result.publishCommand, 'npm publish --provenance');
  assert.equal(result.realWrite, 'NONE');
  assert.equal(result.manualGate, 'PENDING');
  assert.equal(result.realOidcPublishGate.status, 'PENDING');
  assert.equal(result.exitCode, EXIT_CODES.success);
});
