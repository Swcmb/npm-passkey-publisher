// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Real local CLI opt-in integration test for the read-only Stage path.
 * GRACEFUL SKIP by default: it launches a real `npm stage list --json` child
 * through node-pty via runCli() and the NPM_PASSKEY_REAL_STAGE=1 env gate.
 * Opt in with NPM_PASSKEY_CLI_REAL_STAGE_INTEGRATION=1. No Registry write, no
 * npm config write, no provider automation — only the read-only list shape.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { runCli } from '../../src/cli.js';

const optIn = process.env.NPM_PASSKEY_CLI_REAL_STAGE_INTEGRATION === '1';
const nodePtyPresent = existsSync(new URL('../../node_modules/node-pty/package.json', import.meta.url));

test('runCli with REAL_STAGE=1 runs a real npm stage list read through the PTY runner', { skip: !optIn || !nodePtyPresent }, async () => {
  const previous = process.env.NPM_PASSKEY_REAL_STAGE;
  let stdout = '';
  let stderr = '';
  try {
    process.env.NPM_PASSKEY_REAL_STAGE = '1';
    const exitCode = await runCli(['stage', 'list'], {
      writeStdout: (text) => { stdout += text; },
      writeStderr: (text) => { stderr += text; }
    });
    // A successful read reports LISTED with executionMode=real-local and never
    // a real write; an unavailable listing degrades to a recorded FAILED with
    // exit 1 instead of a false success. Only the honest success is asserted.
    assert.equal(exitCode, 0, `expected success, got ${exitCode}: ${stderr}${stdout}`);
    assert.match(stdout, /STAGE LIST RECORDING RESULT: state=LISTED/);
    assert.match(stdout, /executionMode=real-local/);
    assert.match(stdout, /realWrite=NONE/);
    assert.equal(stderr, '');
  } finally {
    if (previous === undefined) delete process.env.NPM_PASSKEY_REAL_STAGE;
    else process.env.NPM_PASSKEY_REAL_STAGE = previous;
  }
});

test('runCli without REAL_STAGE keeps the stage read in the recording boundary', async () => {
  const previous = process.env.NPM_PASSKEY_REAL_STAGE;
  let stdout = '';
  let stderr = '';
  try {
    delete process.env.NPM_PASSKEY_REAL_STAGE;
    const exitCode = await runCli(['stage', 'list'], {
      writeStdout: (text) => { stdout += text; },
      writeStderr: (text) => { stderr += text; }
    });
    assert.equal(exitCode, 0);
    assert.match(stdout, /executionMode=recording/);
    assert.equal(stderr, '');
  } finally {
    if (previous === undefined) delete process.env.NPM_PASSKEY_REAL_STAGE;
    else process.env.NPM_PASSKEY_REAL_STAGE = previous;
  }
});
