// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Real local CLI opt-in integration test. GRACEFUL SKIP by default: it launches
 * a real `npm --version` child through node-pty via runCli() and the
 * NPM_PASSKEY_REAL_EXEC=1 env gate. Opt in with
 * NPM_PASSKEY_CLI_REAL_EXEC_INTEGRATION=1. No Registry call, no npm config
 * write, no provider automation — only the cataloged read-only --version shape.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { runCli } from '../../src/cli.js';

const optIn = process.env.NPM_PASSKEY_CLI_REAL_EXEC_INTEGRATION === '1';
const nodePtyPresent = existsSync(new URL('../../node_modules/node-pty/package.json', import.meta.url));

test('runCli with REAL_EXEC=1 runs npm --version through the real PTY runner', { skip: !optIn || !nodePtyPresent }, async () => {
  const previous = process.env.NPM_PASSKEY_REAL_EXEC;
  let stdout = '';
  let stderr = '';
  try {
    process.env.NPM_PASSKEY_REAL_EXEC = '1';
    const exitCode = await runCli(['exec', '--', '--version'], {
      writeStdout: (text) => { stdout += text; },
      writeStderr: (text) => { stderr += text; }
    });
    assert.equal(exitCode, 0, `expected success, got ${exitCode}: ${stderr}`);
    assert.match(stdout, /verification=real-local-process/);
    assert.match(stdout, /catalogEntryId=npm-version/);
    assert.match(stdout, /stdout: \d+\.\d+\.\d+/);
    assert.equal(stderr, '');
  } finally {
    if (previous === undefined) delete process.env.NPM_PASSKEY_REAL_EXEC;
    else process.env.NPM_PASSKEY_REAL_EXEC = previous;
  }
});

test('runCli without REAL_EXEC stays in the recording boundary', async () => {
  const previous = process.env.NPM_PASSKEY_REAL_EXEC;
  let stdout = '';
  let stderr = '';
  try {
    delete process.env.NPM_PASSKEY_REAL_EXEC;
    const exitCode = await runCli(['exec', '--', '--version'], {
      writeStdout: (text) => { stdout += text; },
      writeStderr: (text) => { stderr += text; }
    });
    assert.equal(exitCode, 0);
    assert.match(stdout, /mock npm exec boundary: no real process was launched/);
    assert.equal(stderr, '');
  } finally {
    if (previous === undefined) delete process.env.NPM_PASSKEY_REAL_EXEC;
    else process.env.NPM_PASSKEY_REAL_EXEC = previous;
  }
});
