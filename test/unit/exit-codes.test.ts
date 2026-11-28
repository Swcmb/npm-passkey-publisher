// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { EXIT_CODES, exitCodeFor } from '../../src/exit-codes.js';

test('exit codes finalize the documented contract', () => {
  assert.deepEqual(EXIT_CODES, {
    success: 0,
    operationalFailure: 1,
    usageError: 2,
    policyBlock: 3,
    userActionRequired: 4
  });
});

test('exitCodeFor maps each semantic class to its finalized code', () => {
  assert.equal(exitCodeFor('verified success'), 0);
  assert.equal(exitCodeFor('operational failure'), 1);
  assert.equal(exitCodeFor('usage/configuration error'), 2);
  assert.equal(exitCodeFor('policy/security block'), 3);
  assert.equal(exitCodeFor('user action required or outcome unresolved'), 4);
});
