// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROUTER = fileURLToPath(new URL('../../src/write-path-router.ts', import.meta.url));
const CLI = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));

function codeOnly(path: string): string {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => {
      const t = line.trimStart();
      return !t.startsWith('*') && !t.startsWith('//') && !t.startsWith('/*');
    })
    .join('\n');
}

test('router has no process, browser, network, or filesystem write surface', () => {
  const code = codeOnly(ROUTER);
  for (const forbidden of [
    'child_process',
    'node:child_process',
    'spawn(',
    'execFile(',
    'fetch(',
    'node:net',
    'node:http',
    'writeFile',
    'appendFile',
    'unlink',
    'rmSync',
    'UiaDriver',
    'windows-ui-automation-adapter',
    'weakensHumanConfirmation'
  ]) {
    assert.equal(code.includes(forbidden), false, `router executable code must not contain ${forbidden}`);
  }
});

test('router never imports a real npm runner or browser launcher', () => {
  const code = codeOnly(ROUTER);
  assert.equal(code.includes('npm-pty-runner'), false);
  assert.equal(code.includes('createRealNpmPtyRunner'), false);
  assert.equal(code.includes('runRealChallenge'), false);
  assert.equal(code.includes('npm-exec'), false);
});

test('CLI write-path argv provider comes only from the explicit approval document', () => {
  const cli = readFileSync(CLI, 'utf8');
  const routerCallStart = cli.indexOf('createWritePathRouter({ readExecutor, writeExecutor, policy })');
  assert.ok(routerCallStart >= 0, 'CLI must wire the router through the opt-in gate');
  const blockStart = cli.indexOf('const policy = writePathPolicyFromEnv(process.env);');
  const humanGatedCall = cli.indexOf('createHumanGatedExecutor({', blockStart);
  assert.ok(humanGatedCall >= 0, 'CLI must build the human-gated write executor');
  const block = cli.slice(blockStart, cli.indexOf('});', humanGatedCall) + 3)
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('//') && !line.trimStart().startsWith('*'))
    .join('\n');
  assert.match(block, /argvProvider/, 'CLI must wire an argv provider into the write executor');
  assert.match(block, /createApprovedArgvProvider\(writeApprovalFromEnv\(process\.env\)\)/, 'the provider must come only from the explicit approval env');
  // No argv is derived from manifest/catalog shapes in the CLI write block.
  assert.equal(block.includes('manifest'), false, 'CLI must not derive argv from the manifest');
  assert.equal(block.includes('catalog'), false, 'CLI must not derive argv from a catalog shape');
});

test('CLI write path is behind the batch-write opt-in gate', () => {
  const cli = readFileSync(CLI, 'utf8');
  assert.match(cli, /BATCH_WRITE_ENV/, 'CLI must reference the batch-write gate');
  const routerCall = cli.indexOf('createWritePathRouter(');
  const writeGate = cli.indexOf("process.env[BATCH_WRITE_ENV] === '1'");
  assert.ok(writeGate >= 0 && routerCall >= 0 && routerCall > writeGate, 'router instantiation must follow the gate');
});
