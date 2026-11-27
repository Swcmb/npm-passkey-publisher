// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { runCli } from '../../src/cli.js';

test('runCli writes stdout and stderr through the supplied sinks and returns exit code', () => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const exitCode = runCli(['setup'], {
    writeStdout: (text) => stdout.push(text),
    writeStderr: (text) => stderr.push(text)
  });

  assert.equal(exitCode, 4);
  assert.equal(stdout.join(''), 'UNSUPPORTED: setup is planned but not implemented\n');
  assert.equal(stderr.join(''), '');
});
