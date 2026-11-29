// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkGeneratedWorkflow,
  generateOidcWorkflow,
  GENERATED_TEMPLATE_ONLY,
  type GeneratedWorkflowMetadata
} from '../../src/oidc-workflow.js';
import { COMMANDS, routeCommand, NO_SIDE_EFFECTS } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { createWorkflowGenerateRouteContext } from '../../src/workflow-edge.js';

/**
 * T-15 contract coverage: FR-20 static acceptance. The generated workflow
 * satisfies every least-privilege policy item, the checker rejects each
 * mandated mutation, the CLI registry exposes `workflow generate` as an
 * available local generator (C-13), and all outputs are labeled
 * generated-template-only with the real OIDC publish gate left PENDING/manual.
 */

const REVIEWED_ACTIONS = Object.freeze([
  { action: 'actions/checkout', sha: 'aaaaaaaaaabbbbbbbbbbccccccccccdddddddddd' },
  { action: 'actions/setup-node', sha: '0123456789abcdef0123456789abcdef01234567' }
]);

function generated(): { yaml: string; metadata: GeneratedWorkflowMetadata } {
  const result = generateOidcWorkflow({
    packageName: 'example-pkg',
    trigger: { event: 'push', branch: 'main' },
    reviewedActions: REVIEWED_ACTIONS,
    registryScope: '@example-scope'
  });
  if (!result.ok) throw new Error(result.error);
  return result.workflow;
}

function check(yamlText: string) {
  return checkGeneratedWorkflow(yamlText, { reviewedActions: REVIEWED_ACTIONS });
}

test('FR-20: generated template passes every least-privilege policy item', () => {
  const result = check(generated().yaml);
  assert.equal(result.ok, true);
  if (result.ok) {
    const ids = result.checks.map((entry) => entry.id);
    for (const id of ['runner', 'permissions', 'actions', 'secrets', 'publishStep', 'persistentToken', 'sentinel']) {
      assert.ok(ids.includes(id), `policy item ${id} must be checked`);
    }
  }
});

test('FR-20: generated template is stage-only and metadata records publishMode', () => {
  const { yaml, metadata } = generated();
  assert.match(yaml, /npm stage publish --provenance --access public/);
  assert.doesNotMatch(yaml, /\bnpm publish\b/);
  assert.equal(metadata.publishMode, 'stage-only');
});

test('FR-20: checker fails closed on a direct npm publish --provenance', () => {
  const result = check(generated().yaml.replace(
    'npm stage publish --provenance --access public',
    'npm publish --provenance --access public'
  ));
  assert.equal(result.ok, false);
  assert.equal((result as { field: string }).field, 'publishStep');
});

test('FR-20: checker rejects a tag-pinned action (mandated rejection 1)', () => {
  const result = check(generated().yaml.replace(
    `uses: actions/checkout@aaaaaaaaaabbbbbbbbbbccccccccccdddddddddd`,
    'uses: actions/checkout@v2'
  ));
  assert.equal(result.ok, false);
  assert.equal((result as { field: string }).field, 'actions');
});

test('FR-20: checker rejects contents: write (mandated rejection 2)', () => {
  const result = check(generated().yaml.replace('contents: read', 'contents: write'));
  assert.equal(result.ok, false);
  assert.equal((result as { field: string }).field, 'permissions');
});

test('FR-20: checker rejects an NPM_TOKEN secret reference (mandated rejection 3)', () => {
  const result = check(`${generated().yaml}\n        env:\n          NPM_TOKEN: \${{ secrets.NPM_TOKEN }}\n`);
  assert.equal(result.ok, false);
  assert.equal((result as { field: string }).field, 'secrets');
});

test('FR-20: checker rejects a self-hosted runner (mandated rejection 4)', () => {
  const result = check(generated().yaml.replace('runs-on: ubuntu-latest', 'runs-on: self-hosted'));
  assert.equal(result.ok, false);
  assert.equal((result as { field: string }).field, 'runsOn');
});

test('FR-20: checker rejects an extra permission scope (mandated rejection 5)', () => {
  const result = check(generated().yaml.replace(
    '      id-token: write',
    '      id-token: write\n      issues: write'
  ));
  assert.equal(result.ok, false);
  assert.equal((result as { field: string }).field, 'permissions');
});

test('C-13: CLI registry exposes workflow generate as an available local generator', () => {
  const spec = COMMANDS.find((command) => command.name === 'workflow generate');
  assert.ok(spec, 'workflow generate must stay in the registry');
  assert.equal(spec.status, 'available');
  assert.doesNotMatch(spec.effects, /none in this task/i);
});

test('C-13: routing workflow generate with injected input stays local and template-only', () => {
  const result = routeCommand(
    ['workflow', 'generate'],
    createWorkflowGenerateRouteContext(
      ['workflow', 'generate'],
      {
        input: {
          packageName: 'example-pkg',
          trigger: { event: 'push', branch: 'main' },
          reviewedActions: REVIEWED_ACTIONS
        },
        env: {}
      }
    )
  );
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /state=generated-template-only/);
  assert.match(result.stdout, /realWrite=NONE/);
  assert.match(result.stdout, /manualGate=PENDING/);
});

test('mock-vs-real: every artifact is generated-template-only and the real gate stays PENDING', () => {
  const { yaml, metadata } = generated();
  assert.equal(metadata.state, GENERATED_TEMPLATE_ONLY);
  const gate = metadata.realOidcPublishGate;
  assert.equal(gate.status, 'PENDING');
  assert.equal(gate.mode, 'manual');
  assert.match(yaml, /GENERATED TEMPLATE ONLY/);
  assert.match(yaml, /PENDING/);
  const serialized = `${yaml}\n${JSON.stringify(metadata)}`.toLowerCase();
  assert.ok(!serialized.includes('oidc publish succeeded'));
});

test('help output lists workflow generate as available', () => {
  const help = routeCommand(['--help'], NO_SIDE_EFFECTS);
  assert.equal(help.exitCode, EXIT_CODES.success);
  assert.match(help.stdout, /workflow generate \[available\]/);
});
