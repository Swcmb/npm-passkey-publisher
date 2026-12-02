// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GENERATED_TEMPLATE_ONLY,
  generateOidcWorkflow,
  REAL_OIDC_PUBLISH_GATE,
  type GeneratedOidcWorkflow,
  type OidcWorkflowInput,
  type ReviewedActionSha
} from '../../src/oidc-workflow.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';

/**
 * T-15 unit coverage: pure deterministic OIDC workflow-template generator.
 * The generator NEVER runs anything: no network, no fs writes, no Actions.
 * Every result is labeled `generated-template-only`; the real OIDC publish
 * gate is PENDING and manual, and no output claims a real publish succeeded.
 */

// Reviewed full-SHA table supplied by the caller (40-hex commit SHAs).
const REVIEWED_ACTIONS: readonly ReviewedActionSha[] = Object.freeze([
  { action: 'actions/checkout', sha: 'aaaaaaaaaabbbbbbbbbbccccccccccdddddddddd' },
  { action: 'actions/setup-node', sha: '0123456789abcdef0123456789abcdef01234567' }
]);

const VALID_INPUT: OidcWorkflowInput = Object.freeze({
  packageName: 'example-pkg',
  trigger: { event: 'push' as const, branch: 'main' },
  reviewedActions: REVIEWED_ACTIONS,
  registryScope: '@example-scope'
});

const VALID_ACTIONS_ONLY: OidcWorkflowInput = Object.freeze({
  packageName: 'example-pkg',
  trigger: { event: 'push' as const, branch: 'main' },
  reviewedActions: REVIEWED_ACTIONS
});

function mustGenerate(input: unknown): GeneratedOidcWorkflow {
  const result = generateOidcWorkflow(input as OidcWorkflowInput);
  if (!result.ok) throw new Error(result.error);
  return result.workflow;
}

test('generates yaml plus metadata labeled generated-template-only', () => {
  const workflow = mustGenerate(VALID_INPUT);
  assert.equal(workflow.metadata.state, GENERATED_TEMPLATE_ONLY);
  assert.equal(workflow.metadata.state, 'generated-template-only');
  assert.equal(typeof workflow.yaml, 'string');
  assert.ok(workflow.yaml.length > 0);
});

test('generation is deterministic for identical input', () => {
  const first = mustGenerate(VALID_INPUT);
  const second = mustGenerate(VALID_INPUT);
  assert.equal(first.yaml, second.yaml);
  assert.deepEqual(first.metadata, second.metadata);
});

test('yaml pins a GitHub-hosted runner and never self-hosted', () => {
  const yaml = mustGenerate(VALID_INPUT).yaml;
  assert.match(yaml, /runs-on:\s*ubuntu-latest/);
  assert.ok(!yaml.includes('self-hosted'));
});

test('yaml permissions are exactly contents: read and id-token: write', () => {
  const yaml = mustGenerate(VALID_INPUT).yaml;
  assert.match(yaml, /permissions:\s*\n\s+contents:\s*read\s*\n\s+id-token:\s*write/);
  assert.ok(!yaml.includes('contents: write'));
  assert.ok(!yaml.includes('write-all'));
});

test('publish step uses native npm OIDC with provenance and no token secrets', () => {
  const yaml = mustGenerate(VALID_INPUT).yaml;
  assert.match(yaml, /npm stage publish --provenance/);
  assert.doesNotMatch(yaml, /\bnpm publish\b/);
  assert.ok(!yaml.includes('NPM_TOKEN'));
  assert.ok(!yaml.includes('NODE_AUTH_TOKEN'));
  assert.ok(!yaml.includes('${{ secrets.'));
});

test('a hosted run can build before publish (pinned Node and npm ci)', () => {
  // A hosted OIDC publish runs `prepack` -> `tsc`; without setup-node's pinned
  // version and `npm ci` the run fails with `tsc: not found` (observed 2026-12-02).
  const yaml = mustGenerate(VALID_INPUT).yaml;
  assert.match(yaml, /node-version:\s*'24\.22\.2'/);
  assert.match(yaml, /cache:\s*npm/);
  assert.match(yaml, /run:\s*npm ci/);
  const installOrder = yaml.indexOf('run: npm ci');
  const publishOrder = Math.min(
    ...[yaml.indexOf('run: npm publish'), yaml.indexOf('run: npm stage publish')]
      .filter((index) => index >= 0)
  );
  assert.ok(installOrder >= 0 && publishOrder >= 0 && installOrder < publishOrder,
    'dependency install must precede the publish step');
});

test('stage-only template never emits direct npm publish', () => {
  const result = generateOidcWorkflow(VALID_INPUT);
  assert.ok(result.ok);
  assert.match(result.workflow.yaml, /npm stage publish --provenance/);
  assert.doesNotMatch(result.workflow.yaml, /npm publish --provenance/);
  assert.doesNotMatch(result.workflow.yaml, /\bnpm publish\b/);
  assert.equal(result.workflow.metadata.publishMode, 'stage-only');
});

test('scoped package emits stage publish with --access public', () => {
  const result = generateOidcWorkflow(VALID_INPUT);
  assert.ok(result.ok);
  assert.match(result.workflow.yaml, /npm stage publish --provenance --access public/);
  assert.equal(result.workflow.metadata.publishCommand, 'npm stage publish --provenance --access public');
  assert.equal(result.workflow.metadata.publishMode, 'stage-only');
});

test('every third-party action ref is a reviewed full 40-hex SHA from the caller table', () => {
  const yaml = mustGenerate(VALID_INPUT).yaml;
  for (const reviewed of REVIEWED_ACTIONS) {
    assert.ok(yaml.includes(`uses: ${reviewed.action}@${reviewed.sha}`),
      `expected pinned ref for ${reviewed.action}`);
  }
  assert.ok(!/uses:\s*\S+@(?!0123456789abcdef0123456789abcdef01234567|aaaaaaaaaabbbbbbbbbbccccccccccdddddddddd)\S+/.test(yaml));
});

test('workflow_dispatch trigger emits on: workflow_dispatch', () => {
  const workflow = mustGenerate({ ...VALID_INPUT, trigger: { event: 'workflow_dispatch' } });
  assert.match(workflow.yaml, /workflow_dispatch/);
  assert.ok(!workflow.yaml.includes('branches:'));
});

test('metadata records the reviewed SHA table, scope, and publish command', () => {
  const metadata = mustGenerate(VALID_INPUT).metadata;
  assert.deepEqual(metadata.reviewedActions, REVIEWED_ACTIONS);
  assert.equal(metadata.registryScope, '@example-scope');
  assert.equal(metadata.publishCommand, 'npm stage publish --provenance --access public');
  assert.equal(metadata.publishMode, 'stage-only');
  assert.equal(metadata.persistentWriteToken, false);
  assert.equal(metadata.oidcMode, 'native-npm-oidc');
});

test('real OIDC publish gate is PENDING and manual in metadata', () => {
  const gate = mustGenerate(VALID_INPUT).metadata.realOidcPublishGate;
  assert.equal(REAL_OIDC_PUBLISH_GATE.status, 'PENDING');
  assert.equal(REAL_OIDC_PUBLISH_GATE.mode, 'manual');
  assert.equal(gate.status, 'PENDING');
  assert.equal(gate.mode, 'manual');
  assert.match(gate.detail, /static checks never satisfy this gate/);
});

test('no output claims a real OIDC publish succeeded', () => {
  const workflow = mustGenerate(VALID_INPUT);
  const serialized = `${workflow.yaml}\n${JSON.stringify(workflow.metadata)}`.toLowerCase();
  for (const claim of ['oidc publish succeeded', 'publish succeeded', 'published successfully', 'real oidc publish: success']) {
    assert.ok(!serialized.includes(claim), `must not claim: ${claim}`);
  }
});

test('unscoped package omits --access public', () => {
  const workflow = mustGenerate(VALID_ACTIONS_ONLY);
  assert.equal(workflow.metadata.publishCommand, 'npm stage publish --provenance');
  assert.match(workflow.yaml, /npm stage publish --provenance/);
  assert.doesNotMatch(workflow.yaml, /--access public/);
  assert.equal(workflow.metadata.publishMode, 'stage-only');
});

test('empty packageName fails closed naming the field', () => {
  const result = generateOidcWorkflow({ ...VALID_INPUT, packageName: '' });
  assert.equal(result.ok, false);
  assert.equal((result as { field: string }).field, 'packageName');
  assert.equal((result as { exitCode: number }).exitCode, EXIT_CODES.usageError);
});

test('malformed packageName fails closed naming the field', () => {
  const result = generateOidcWorkflow({ ...VALID_INPUT, packageName: 'Not A Package!' });
  assert.equal(result.ok, false);
  assert.equal((result as { field: string }).field, 'packageName');
});

test('push trigger without branch fails closed naming trigger.branch', () => {
  const result = generateOidcWorkflow({ ...VALID_ACTIONS_ONLY, trigger: { event: 'push' } });
  assert.equal(result.ok, false);
  assert.equal((result as { field: string }).field, 'trigger.branch');
});

test('unknown trigger event fails closed naming trigger.event', () => {
  const result = generateOidcWorkflow({
    ...VALID_ACTIONS_ONLY,
    trigger: { event: 'schedule' }
  } as unknown as OidcWorkflowInput);
  assert.equal(result.ok, false);
  assert.equal((result as { field: string }).field, 'trigger.event');
});

test('branch with unsafe characters fails closed naming trigger.branch', () => {
  const result = generateOidcWorkflow({ ...VALID_ACTIONS_ONLY, trigger: { event: 'push', branch: 'main; rm -rf' } });
  assert.equal(result.ok, false);
  assert.equal((result as { field: string }).field, 'trigger.branch');
});

test('empty reviewed-SHA table fails closed naming the field', () => {
  const result = generateOidcWorkflow({ ...VALID_ACTIONS_ONLY, reviewedActions: [] });
  assert.equal(result.ok, false);
  assert.equal((result as { field: string }).field, 'reviewedActions');
});

test('tag-shaped action name in the reviewed table fails closed naming the field', () => {
  const result = generateOidcWorkflow({
    ...VALID_ACTIONS_ONLY,
    reviewedActions: [...REVIEWED_ACTIONS, { action: 'actions/checkout@v4', sha: 'a'.repeat(40) }]
  });
  assert.equal(result.ok, false);
  assert.equal((result as { field: string }).field, 'reviewedActions');
});

test('non-40-hex sha in the reviewed table fails closed naming the field', () => {
  const result = generateOidcWorkflow({
    ...VALID_ACTIONS_ONLY,
    reviewedActions: [{ action: 'actions/checkout', sha: 'v4' }]
  });
  assert.equal(result.ok, false);
  assert.equal((result as { field: string }).field, 'reviewedActions');
});

test('malformed registryScope fails closed naming the field', () => {
  const result = generateOidcWorkflow({ ...VALID_INPUT, registryScope: 'not-a-scope' });
  assert.equal(result.ok, false);
  assert.equal((result as { field: string }).field, 'registryScope');
});

test('sentinel-bearing input fields are rejected with policyBlock and redacted errors', () => {
  for (const sentinel of Object.values(TEST_SENTINELS)) {
    for (const field of ['packageName', 'registryScope'] as const) {
      const result = generateOidcWorkflow({ ...VALID_INPUT, [field]: sentinel });
      assert.equal(result.ok, false, `${field} must reject sentinel`);
      assert.equal((result as { exitCode: number }).exitCode, EXIT_CODES.policyBlock);
      assert.equal((result as { field: string }).field, field);
      assert.ok(!(result as { error: string }).error.includes(sentinel), 'error must be redacted');
    }
    const branchResult = generateOidcWorkflow({
      ...VALID_ACTIONS_ONLY,
      trigger: { event: 'push', branch: sentinel }
    });
    assert.equal(branchResult.ok, false);
    assert.equal((branchResult as { exitCode: number }).exitCode, EXIT_CODES.policyBlock);
    assert.ok(!(branchResult as { error: string }).error.includes(sentinel));
  }
});

test('generated yaml and metadata contain zero sentinel occurrence', () => {
  const workflow = mustGenerate(VALID_INPUT);
  const serialized = `${workflow.yaml}\n${JSON.stringify(workflow.metadata)}`;
  for (const sentinel of Object.values(TEST_SENTINELS)) {
    assert.ok(!serialized.includes(sentinel));
  }
});

/**
 * Regression: the generator used to emit
 * `name: Pinned action step 1: actions/checkout`. The second ": " makes the
 * plain scalar a nested mapping, so GitHub reported "This run likely failed
 * because of a workflow file issue", created zero jobs, and exposed no
 * workflow_dispatch trigger — while every static policy check still passed.
 */
test('every emitted line is a safe YAML key/value pair with no nested ": " scalar', () => {
  for (const input of [VALID_INPUT, VALID_ACTIONS_ONLY, { ...VALID_INPUT, trigger: { event: 'workflow_dispatch' as const } }]) {
    const workflow = mustGenerate(input);
    for (const [index, line] of workflow.yaml.split('\n').entries()) {
      if (line.trim().length === 0 || /^\s*#/.test(line)) continue;
      const pair = line.match(/^([ ]*(?:-[ ]+)?)([A-Za-z_][A-Za-z0-9_.-]*):(?:\s+(.*))?$/);
      if (pair === null) {
        // A plain sequence item is legitimate (`- main` under `branches:`).
        const item = line.match(/^[ ]*-[ ]+(.+)$/);
        assert.ok(item, `line ${index + 1} must be "key: value" or a sequence item: ${line}`);
        const scalar = (item[1] ?? '').trim();
        assert.ok(scalar.length > 0, `line ${index + 1} sequence item must not be empty: ${line}`);
        assert.ok(!scalar.includes(': '), `line ${index + 1} sequence item has a nested ": ": ${line}`);
        assert.ok(!/(^|[ ])#/.test(scalar), `line ${index + 1} sequence item has a comment marker: ${line}`);
        continue;
      }
      const value = (pair[3] ?? '').trim();
      assert.ok(!value.includes(': '), `line ${index + 1} has a nested ": " scalar: ${line}`);
      assert.ok(!/(^|[ ])#/.test(value), `line ${index + 1} has an inline comment marker: ${line}`);
    }
  }
});

test('every action step keeps a human label that is YAML-safe', () => {
  const workflow = mustGenerate(VALID_ACTIONS_ONLY);
  for (const reviewed of REVIEWED_ACTIONS) {
    assert.ok(
      workflow.yaml.includes(`- name: Pinned action step`) && workflow.yaml.includes(`(${reviewed.action})`),
      `expected a YAML-safe label naming ${reviewed.action}`
    );
  }
});
