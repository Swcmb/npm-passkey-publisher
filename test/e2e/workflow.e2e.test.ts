// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * C-13 e2e coverage over the spawned public CLI. The workflow generate command
 * is available, requires the caller to supply a reviewed full-SHA table through
 * an explicit env boundary, and never writes a file or claims a real publish.
 */

const CLI_PATH = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const WORKFLOW_INPUT_ENV = 'NPM_PASSKEY_WORKFLOW_INPUT';

const REVIEWED_ACTIONS = Object.freeze([
  { action: 'actions/checkout', sha: 'aaaaaaaaaabbbbbbbbbbccccccccccdddddddddd' },
  { action: 'actions/setup-node', sha: '0123456789abcdef0123456789abcdef01234567' }
]);

const VALID_INPUT = Object.freeze({
  packageName: 'e2e-pkg',
  trigger: { event: 'push', branch: 'main' },
  reviewedActions: REVIEWED_ACTIONS,
  registryScope: '@e2e-scope'
});

function runCli(args: string[], env: NodeJS.ProcessEnv = {}): { status: number | null; stdout: string; stderr: string } {
  const baseEnv = { ...process.env };
  delete baseEnv[WORKFLOW_INPUT_ENV];
  const result = spawnSync(process.execPath, [
    '--import', 'tsx',
    CLI_PATH,
    ...args
  ], { cwd: ROOT, encoding: 'utf8', env: { ...baseEnv, ...env } });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

test('workflow generate --help is help and lists the command as available through the real CLI', () => {
  const result = runCli(['workflow', 'generate', '--help']);
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /^- workflow generate \[available\]$/m);
});

test('workflow generate without reviewed input fails closed with exit 2 through the real CLI', () => {
  const result = runCli(['workflow', 'generate']);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /USAGE ERROR/);
  assert.match(result.stderr, new RegExp(WORKFLOW_INPUT_ENV));
});

test('workflow generate with env input emits a least-privilege template through the real CLI', () => {
  const result = runCli(['workflow', 'generate'], {
    [WORKFLOW_INPUT_ENV]: JSON.stringify(VALID_INPUT)
  });
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /WORKFLOW GENERATE RESULT: state=generated-template-only exitCode=0/);
  assert.match(result.stdout, /runs-on:\s*ubuntu-latest/);
  assert.match(result.stdout, /contents:\s*read/);
  assert.match(result.stdout, /id-token:\s*write/);
  for (const action of REVIEWED_ACTIONS) {
    assert.ok(result.stdout.includes(`uses: ${action.action}@${action.sha}`), `missing pinned ref ${action.action}`);
  }
  assert.match(result.stdout, /realWrite=NONE/);
  assert.match(result.stdout, /manualGate=PENDING/);
  assert.doesNotMatch(result.stdout, /NPM_TOKEN|NODE_AUTH_TOKEN|\$\{\{\s*secrets\./);
});

test('workflow generate with a malformed env payload fails closed with exit 2', () => {
  const result = runCli(['workflow', 'generate'], {
    [WORKFLOW_INPUT_ENV]: 'not-json'
  });
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /USAGE ERROR/);
});
