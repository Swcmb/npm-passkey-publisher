// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyExitCode } from '../../src/exit-codes.js';

test('classifyExitCode separates operational failure from policy block', () => {
  assert.equal(classifyExitCode('operational'), 1);
  assert.equal(classifyExitCode('policy'), 3);
});
