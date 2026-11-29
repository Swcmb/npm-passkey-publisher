// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { routeCommand } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import type { OidcWorkflowInput } from '../../src/oidc-workflow.js';
import { createWorkflowGenerateRouteContext } from '../../src/workflow-edge.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';

/**
 * C-13 security coverage. The CLI workflow edge is a pure local generator:
 * it never spawns a process, writes a file, fetches a ref, or claims a real
 * OIDC publish. Secret sentinels are rejected before generation, all output is
 * redacted, and every artifact carries generated-template-only + PENDING gate.
 */

const ARGS = ['workflow', 'generate'] as const;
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

function generate(input: unknown) {
  return routeCommand(ARGS, createWorkflowGenerateRouteContext(ARGS, { input, env: {} }));
}

test('C-13: secret sentinels in top-level input fields are rejected before generation', () => {
  for (const sentinel of Object.values(TEST_SENTINELS)) {
    for (const field of ['packageName', 'registryScope'] as const) {
      const result = generate({ ...VALID_INPUT, [field]: sentinel });
      assert.equal(result.exitCode, EXIT_CODES.policyBlock, `${field} must be a policy block`);
      assert.equal(result.stdout, '');
      assert.ok(!(result.stdout + result.stderr).includes(sentinel), 'sentinel must not leak');
      assert.match(result.stderr, /\[REDACTED\]/);
    }
  }
});

test('C-13: a secret sentinel in the trigger branch is rejected before generation', () => {
  for (const sentinel of Object.values(TEST_SENTINELS)) {
    const result = generate({
      ...VALID_INPUT,
      trigger: { event: 'push', branch: sentinel }
    });
    assert.equal(result.exitCode, EXIT_CODES.policyBlock);
    assert.equal(result.stdout, '');
    assert.ok(!(result.stdout + result.stderr).includes(sentinel));
  }
});

test('C-13: a secret sentinel in a reviewed action field is rejected before generation', () => {
  for (const sentinel of Object.values(TEST_SENTINELS)) {
    const result = generate({
      ...VALID_INPUT,
      reviewedActions: [{ action: 'actions/checkout', sha: sentinel }]
    });
    assert.equal(result.exitCode, EXIT_CODES.policyBlock);
    assert.equal(result.stdout, '');
    assert.ok(!(result.stdout + result.stderr).includes(sentinel));
  }
});

test('C-13: generated output contains no long-lived npm token material', () => {
  const result = generate(VALID_INPUT);
  assert.equal(result.exitCode, EXIT_CODES.success);
  for (const forbidden of ['NPM_TOKEN', 'NODE_AUTH_TOKEN', '${{ secrets.', 'npm token create', 'write-all']) {
    assert.ok(!result.stdout.includes(forbidden), `output must not contain ${forbidden}`);
  }
});

test('C-13: every successful artifact is template-only with a PENDING manual gate', () => {
  const result = generate(VALID_INPUT);
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.match(result.stdout, /state=generated-template-only/);
  assert.match(result.stdout, /realWrite=NONE/);
  assert.match(result.stdout, /manualGate=PENDING/);
  assert.match(result.stdout, /realOidcPublishGate: status=PENDING mode=manual/);
  assert.match(result.stdout, /GENERATED TEMPLATE ONLY/);
  assert.doesNotMatch(result.stdout, /oidc publish succeeded|publish succeeded|published successfully/i);
});

test('C-13: the workflow edge source has no process, network, or fs-write surface', () => {
  const source = readFileSync(new URL('../../src/workflow-edge.ts', import.meta.url), 'utf8');
  for (const forbidden of [
    'spawn(', 'execFile(', 'exec(', 'fetch(', 'http.request', 'https.request',
    'writeFileSync', 'appendFileSync', 'mkdirSync', 'rmSync', 'createWriteStream'
  ]) {
    assert.ok(!source.includes(forbidden), `workflow edge must not contain ${forbidden}`);
  }
});

test('C-13: CLI and command renderer also stay free of side-effect boundaries', () => {
  const cli = readFileSync(new URL('../../src/cli.ts', import.meta.url), 'utf8');
  const commands = readFileSync(new URL('../../src/commands.ts', import.meta.url), 'utf8');
  for (const source of [cli, commands]) {
    for (const forbidden of ['spawn(', 'execFile(', 'fetch(']) {
      assert.ok(!source.includes(forbidden), `public CLI path must not contain ${forbidden}`);
    }
  }
});
