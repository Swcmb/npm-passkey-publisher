// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { COMMANDS, routeCommand, type RouteContext } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import type { OidcWorkflowInput } from '../../src/oidc-workflow.js';
import {
  createWorkflowGenerateRouteContext,
  WORKFLOW_INPUT_ENV
} from '../../src/workflow-edge.js';

/**
 * C-13 contract coverage. `workflow generate` is an available, purely local
 * command that generates a least-privilege generated-template-only workflow
 * from a caller-supplied reviewed full-SHA table. The CLI never invents or
 * fetches Action SHAs, never writes a file, never runs Actions, and keeps the
 * real OIDC publish gate PENDING/manual.
 */

const REVIEWED_ACTIONS = Object.freeze([
  { action: 'actions/checkout', sha: 'aaaaaaaaaabbbbbbbbbbccccccccccdddddddddd' },
  { action: 'actions/setup-node', sha: '0123456789abcdef0123456789abcdef01234567' }
]);

const VALID_INPUT: OidcWorkflowInput = Object.freeze({
  packageName: 'example-pkg',
  trigger: { event: 'push' as const, branch: 'main' },
  reviewedActions: REVIEWED_ACTIONS,
  registryScope: '@example-scope'
});

const ARGS = ['workflow', 'generate'] as const;

function ctx(input: unknown): RouteContext {
  return createWorkflowGenerateRouteContext(ARGS, { input, env: {} });
}

test('C-13: workflow generate is available in the registry with truthful effects', () => {
  const spec = COMMANDS.find((command) => command.name === 'workflow generate');
  assert.ok(spec, 'workflow generate must stay in the registry');
  assert.equal(spec.status, 'available');
  assert.deepEqual(spec.pattern, ['workflow', 'generate']);
  assert.doesNotMatch(spec.effects, /none in this task/i);
  assert.match(spec.effects, /generated-template-only|no real OIDC publish/i);
  assert.match(spec.confirmations, /manual gate|manual/i);
});

test('C-13: generate produces a least-privilege template via injected input', () => {
  const result = routeCommand(ARGS, ctx(VALID_INPUT));
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /WORKFLOW GENERATE RESULT: state=generated-template-only exitCode=0/);
  assert.match(result.stdout, /runs-on:\s*ubuntu-latest/);
  assert.match(result.stdout, /contents:\s*read/);
  assert.match(result.stdout, /id-token:\s*write/);
  for (const action of REVIEWED_ACTIONS) {
    assert.ok(result.stdout.includes(`uses: ${action.action}@${action.sha}`), `missing pinned ref ${action.action}`);
  }
  assert.match(result.stdout, /npm stage publish --provenance --access public/);
  assert.doesNotMatch(result.stdout, /\bnpm publish\b/);
  assert.match(result.stdout, /realWrite=NONE/);
  assert.match(result.stdout, /manualGate=PENDING/);
  assert.match(result.stdout, /realOidcPublishGate: status=PENDING mode=manual/);
  assert.doesNotMatch(result.stdout, /NPM_TOKEN|NODE_AUTH_TOKEN|\$\{\{\s*secrets\./);
});

test('C-13: missing input fails closed with a usage error naming the env boundary', () => {
  const result = routeCommand(ARGS, createWorkflowGenerateRouteContext(ARGS, { env: {} }));
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /USAGE ERROR/);
  assert.match(result.stderr, new RegExp(WORKFLOW_INPUT_ENV));
});

test('C-13: malformed JSON input fails closed with a usage error and no output', () => {
  const result = routeCommand(ARGS, createWorkflowGenerateRouteContext(ARGS, {
    env: { [WORKFLOW_INPUT_ENV]: '{not json' }
  }));
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /USAGE ERROR/);
});

test('C-13: input is validated by the pure generator before any rendering', () => {
  const bad = { ...VALID_INPUT, reviewedActions: [{ action: 'actions/checkout', sha: 'v4' }] };
  const result = routeCommand(ARGS, ctx(bad));
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /field=reviewedActions/);
});

test('C-13: a reviewed full-SHA table supplied through the env boundary is used verbatim', () => {
  const result = routeCommand(ARGS, createWorkflowGenerateRouteContext(ARGS, {
    env: { [WORKFLOW_INPUT_ENV]: JSON.stringify(VALID_INPUT) }
  }));
  assert.equal(result.exitCode, EXIT_CODES.success);
  for (const action of REVIEWED_ACTIONS) {
    assert.ok(result.stdout.includes(`uses: ${action.action}@${action.sha}`), `env SHA ${action.action} must be honored`);
  }
});

test('C-13: workflow_dispatch input emits a manual-trigger template', () => {
  const result = routeCommand(ARGS, ctx({ ...VALID_INPUT, trigger: { event: 'workflow_dispatch' } }));
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /workflow_dispatch/);
  assert.doesNotMatch(result.stdout, /branches:/);
});

test('C-13: help lists workflow generate as available', () => {
  const help = routeCommand(['--help']);
  assert.equal(help.exitCode, EXIT_CODES.success);
  assert.match(help.stdout, /^- workflow generate \[available\]$/m);
});
