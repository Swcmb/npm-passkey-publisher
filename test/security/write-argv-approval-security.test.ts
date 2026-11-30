// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('../../src/write-argv-approval.ts', import.meta.url));

function codeOnly(path: string): string {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => {
      const t = line.trimStart();
      return !t.startsWith('*') && !t.startsWith('//') && !t.startsWith('/*');
    })
    .join('\n');
}

test('approval module has no process, browser, network, or filesystem surface', () => {
  const code = codeOnly(SRC);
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
    'readFileSync',
    'runRealChallenge',
    'npm-pty-runner',
    'UiaDriver',
    'weakensHumanConfirmation'
  ]) {
    assert.equal(code.includes(forbidden), false, `approval code must not contain ${forbidden}`);
  }
});

test('approval module only redacts and never logs raw argv', () => {
  const code = codeOnly(SRC);
  assert.match(code, /redact/);
  assert.equal(code.includes('console.log'), false);
  assert.equal(code.includes('console.error'), false);
});

test('argv can only originate from the parsed approval document', () => {
  const code = codeOnly(SRC);
  // The only argv assignment paths are frozen copies of approved.argv.
  assert.match(code, /approved\.argv/);
  assert.match(code, /Object\.freeze\(\[\.\.\.approved\.argv\]\)/);
  // No manifest/catalog derivation APIs are referenced.
  assert.equal(code.includes('planManifest'), false);
  assert.equal(code.includes('NPM_COMMAND_CATALOG'), false);
  assert.equal(code.includes('shapes'), false);
});
