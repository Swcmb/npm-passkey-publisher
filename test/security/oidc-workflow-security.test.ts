// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkGeneratedWorkflow,
  generateOidcWorkflow,
  type CheckGeneratedWorkflowResult
} from '../../src/oidc-workflow.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';

/**
 * T-15 security coverage: the static workflow-policy checker is pure,
 * fail-closed, and names the offending field. It MUST reject a tag-pinned
 * action, `contents: write`, an `NPM_TOKEN` secret reference, a self-hosted
 * runner, and any extra permission scope. Diagnostics are redacted and no
 * sentinel ever appears in generated YAML, status output, or errors.
 */

const REVIEWED_ACTIONS = Object.freeze([
  { action: 'actions/checkout', sha: 'aaaaaaaaaabbbbbbbbbbccccccccccdddddddddd' },
  { action: 'actions/setup-node', sha: '0123456789abcdef0123456789abcdef01234567' }
]);

function generatedYaml(): string {
  const result = generateOidcWorkflow({
    packageName: 'example-pkg',
    trigger: { event: 'push', branch: 'main' },
    reviewedActions: REVIEWED_ACTIONS,
    registryScope: '@example-scope'
  });
  if (!result.ok) throw new Error(result.error);
  return result.workflow.yaml;
}

function check(yamlText: string): CheckGeneratedWorkflowResult {
  return checkGeneratedWorkflow(yamlText, { reviewedActions: REVIEWED_ACTIONS });
}

function expectFail(yamlText: string, field: string): void {
  const result = check(yamlText);
  assert.equal(result.ok, false, `expected rejection for field=${field}`);
  assert.equal((result as { field: string }).field, field);
  assert.equal((result as { exitCode: number }).exitCode, EXIT_CODES.policyBlock);
}

test('generated template passes its own policy check', () => {
  const result = check(generatedYaml());
  assert.equal(result.ok, true);
});

test('REJECTS a tag-pinned action ref', () => {
  const yaml = generatedYaml().replace(
    `uses: actions/checkout@aaaaaaaaaabbbbbbbbbbccccccccccdddddddddd`,
    'uses: actions/checkout@v4'
  );
  expectFail(yaml, 'actions');
});

test('REJECTS a branch-pinned action ref', () => {
  const yaml = generatedYaml().replace(
    `uses: actions/setup-node@0123456789abcdef0123456789abcdef01234567`,
    'uses: actions/setup-node@main'
  );
  expectFail(yaml, 'actions');
});

test('REJECTS a full-SHA action ref that is not in the reviewed table', () => {
  const yaml = generatedYaml().replace(
    `uses: actions/checkout@aaaaaaaaaabbbbbbbbbbccccccccccdddddddddd`,
    'uses: actions/checkout@bbbbbbbbbbccccccccccddddddddddaaaaaaaaaa'
  );
  expectFail(yaml, 'actions');
});

test('REJECTS a malformed uses reference with no @ ref', () => {
  const yaml = generatedYaml().replace(
    `uses: actions/checkout@aaaaaaaaaabbbbbbbbbbccccccccccdddddddddd`,
    'uses: actions/checkout'
  );
  expectFail(yaml, 'actions');
});

test('REJECTS contents: write permission', () => {
  const yaml = generatedYaml().replace('contents: read', 'contents: write');
  expectFail(yaml, 'permissions');
});

test('REJECTS an extra permission scope', () => {
  const yaml = generatedYaml().replace(
    '      id-token: write',
    '      id-token: write\n      packages: write'
  );
  expectFail(yaml, 'permissions');
});

test('REJECTS a comment line injected inside the permissions block followed by an extra scope', () => {
  const yaml = generatedYaml().replace(
    '      id-token: write',
    '      id-token: write\n      # sneaky comment\n      packages: write'
  );
  expectFail(yaml, 'permissions');
});

test('REJECTS a second permissions block granting write-all', () => {
  const yaml = `${generatedYaml()}  second-job:\n    permissions: write-all\n`;
  expectFail(yaml, 'permissions');
});

test('REJECTS multi-document YAML input', () => {
  const yaml = `${generatedYaml()}---\nname: second-doc\n`;
  expectFail(yaml, 'yamlText');
});

test('REJECTS write-all permission', () => {
  const yaml = generatedYaml().replace(
    /permissions:\s*\n\s+contents:\s*read\s*\n\s+id-token:\s*write/,
    'permissions: write-all'
  );
  expectFail(yaml, 'permissions');
});

test('REJECTS missing id-token: write', () => {
  const yaml = generatedYaml().replace(/\s+id-token:\s*write/, '');
  expectFail(yaml, 'permissions');
});

test('REJECTS a self-hosted runner', () => {
  const yaml = generatedYaml().replace('runs-on: ubuntu-latest', 'runs-on: self-hosted');
  expectFail(yaml, 'runsOn');
});

test('REJECTS an unknown runner label', () => {
  const yaml = generatedYaml().replace('runs-on: ubuntu-latest', 'runs-on: my-private-runner');
  expectFail(yaml, 'runsOn');
});

test('REJECTS an NPM_TOKEN secret reference', () => {
  const yaml = `${generatedYaml()}\n        env:\n          NPM_TOKEN: \${{ secrets.NPM_TOKEN }}\n`;
  expectFail(yaml, 'secrets');
});

test('REJECTS a NODE_AUTH_TOKEN secret reference', () => {
  const yaml = `${generatedYaml()}\n        env:\n          NODE_AUTH_TOKEN: \${{ secrets.NODE_AUTH_TOKEN }}\n`;
  expectFail(yaml, 'secrets');
});

test('REJECTS any secrets context expression', () => {
  const yaml = `${generatedYaml()}\n        run: echo \${{ secrets.GITHUB_TOKEN }}\n`;
  expectFail(yaml, 'secrets');
});

test('REJECTS stage publish without --provenance', () => {
  const yaml = generatedYaml().replace('npm stage publish --provenance --access public', 'npm stage publish --access public');
  expectFail(yaml, 'publishStep');
});

test('REJECTS a direct npm publish --provenance in a stage-only template', () => {
  const yaml = generatedYaml().replace('npm stage publish --provenance --access public', 'npm publish --provenance --access public');
  expectFail(yaml, 'publishStep');
});

test('REJECTS any direct npm publish step even when a stage publish step is present', () => {
  const yaml = `${generatedYaml()}\n      - name: direct publish\n        run: npm publish --provenance\n`;
  expectFail(yaml, 'publishStep');
});

test('REJECTS a template with no publish step', () => {
  const yaml = generatedYaml().replace(/^ {6}- name: Stage publish[\s\S]*?run: npm stage publish[^\n]*/m, '      - name: noop\n        run: echo noop');
  expectFail(yaml, 'publishStep');
});

test('REJECTS an npm token mint step (persistent write token)', () => {
  const yaml = `${generatedYaml()}\n      - name: mint token\n        run: npm token create\n`;
  expectFail(yaml, 'persistentToken');
});

test('REJECTS empty yamlText naming the field', () => {
  const result = checkGeneratedWorkflow('', { reviewedActions: REVIEWED_ACTIONS });
  assert.equal(result.ok, false);
  assert.equal((result as { field: string }).field, 'yamlText');
});

test('REJECTS a non-string yamlText naming the field', () => {
  const result = checkGeneratedWorkflow(undefined as unknown as string, { reviewedActions: REVIEWED_ACTIONS });
  assert.equal(result.ok, false);
  assert.equal((result as { field: string }).field, 'yamlText');
});

test('REJECTS a reviewed-SHA table that is empty naming the field', () => {
  const result = checkGeneratedWorkflow(generatedYaml(), { reviewedActions: [] });
  assert.equal(result.ok, false);
  assert.equal((result as { field: string }).field, 'reviewedActions');
});

test('REJECTS sentinel-bearing yamlText with redacted diagnostics', () => {
  for (const sentinel of Object.values(TEST_SENTINELS)) {
    const result = check(`${generatedYaml()}\n        run: echo ${sentinel}\n`);
    assert.equal(result.ok, false);
    assert.equal((result as { exitCode: number }).exitCode, EXIT_CODES.policyBlock);
    assert.ok(!(result as { error: string }).error.includes(sentinel), 'error must be redacted');
  }
});

test('checker failure output names the policy field and is redacted', () => {
  const result = check(generatedYaml().replace('contents: read', 'contents: write'));
  assert.equal(result.ok, false);
  assert.equal((result as { field: string }).field, 'permissions');
  assert.match((result as { error: string }).error, /field=permissions/);
});

test('generated YAML, metadata, and checker errors carry zero sentinel occurrence', () => {
  const yaml = generatedYaml();
  for (const sentinel of Object.values(TEST_SENTINELS)) {
    assert.ok(!yaml.includes(sentinel), 'generated yaml must not embed sentinels');
    const failing = checkGeneratedWorkflow(`${yaml}\n          env:\n            NPM_TOKEN: ${sentinel}\n`, { reviewedActions: REVIEWED_ACTIONS });
    assert.equal(failing.ok, false);
    assert.ok(!(failing as { error: string }).error.includes(sentinel), 'error must be redacted');
  }
});
