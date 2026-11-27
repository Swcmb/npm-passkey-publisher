// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LEGAL_OP_TRANSITIONS,
  OP_STATES,
  TERMINAL_OP_STATES,
  IllegalOpTransitionError,
  assertLegalOpTransition,
  isOpState,
  isTerminalOpState
} from '../../src/scheduler-state.js';
import { EXIT_CODES } from '../../src/exit-codes.js';

test('FR-14 defines exactly these lifecycle states', () => {
  assert.deepEqual(
    [...OP_STATES].sort(),
    [
      'AUTHENTICATED',
      'AUTH_PENDING',
      'BLOCKED_BY_POLICY',
      'DISCOVERED',
      'EXECUTING',
      'FAILED',
      'NEEDS_USER_ACTION',
      'POSTCONDITION_MISMATCH',
      'PREFLIGHT_OK',
      'SKIPPED',
      'SUCCEEDED',
      'UNKNOWN_OUTCOME',
      'VERIFYING'
    ].sort()
  );
});

test('terminal set covers FAILED, NEEDS_USER_ACTION, BLOCKED_BY_POLICY, POSTCONDITION_MISMATCH, SKIPPED, SUCCEEDED', () => {
  assert.deepEqual([...TERMINAL_OP_STATES].sort(), [
    'BLOCKED_BY_POLICY',
    'FAILED',
    'NEEDS_USER_ACTION',
    'POSTCONDITION_MISMATCH',
    'SKIPPED',
    'SUCCEEDED'
  ].sort());
});

test('UNKNOWN_OUTCOME is a scheduler halt, not a blind-retry state; its only exits are reconciliation-driven', () => {
  assert.equal(isTerminalOpState('UNKNOWN_OUTCOME'), false);
  const exits = [...LEGAL_OP_TRANSITIONS.UNKNOWN_OUTCOME];
  assert.ok(exits.includes('POSTCONDITION_MISMATCH'));
  assert.ok(exits.includes('SUCCEEDED'));
  assert.ok(exits.includes('EXECUTING'));
  assert.ok(!exits.includes('DISCOVERED'));
  assert.ok(!exits.includes('PREFLIGHT_OK'));
});

test('BLOCKED_BY_POLICY is an absorbing terminal: no transitions out', () => {
  assert.equal(isTerminalOpState('BLOCKED_BY_POLICY'), true);
  assert.deepEqual([...LEGAL_OP_TRANSITIONS.BLOCKED_BY_POLICY], []);
});

test('POSTCONDITION_MISMATCH is absorbing: no automatic retry/rollback/republish transitions', () => {
  assert.equal(isTerminalOpState('POSTCONDITION_MISMATCH'), true);
  assert.deepEqual([...LEGAL_OP_TRANSITIONS.POSTCONDITION_MISMATCH], []);
});

test('legal transitions are accepted', () => {
  assertLegalOpTransition('DISCOVERED', 'PREFLIGHT_OK');
  assertLegalOpTransition('PREFLIGHT_OK', 'AUTH_PENDING');
  assertLegalOpTransition('AUTH_PENDING', 'AUTHENTICATED');
  assertLegalOpTransition('AUTHENTICATED', 'EXECUTING');
  assertLegalOpTransition('EXECUTING', 'VERIFYING');
  assertLegalOpTransition('EXECUTING', 'UNKNOWN_OUTCOME');
  assertLegalOpTransition('VERIFYING', 'SUCCEEDED');
  assertLegalOpTransition('VERIFYING', 'POSTCONDITION_MISMATCH');
  assertLegalOpTransition('UNKNOWN_OUTCOME', 'POSTCONDITION_MISMATCH');
  assertLegalOpTransition('UNKNOWN_OUTCOME', 'EXECUTING');
  assertLegalOpTransition('DISCOVERED', 'BLOCKED_BY_POLICY');
  assertLegalOpTransition('DISCOVERED', 'SKIPPED');
});

test('illegal transition throws a usage-class error and names both states', () => {
  assert.throws(
    () => assertLegalOpTransition('PREFLIGHT_OK', 'SUCCEEDED'),
    (error: unknown) =>
      error instanceof IllegalOpTransitionError &&
      error.from === 'PREFLIGHT_OK' &&
      error.to === 'SUCCEEDED' &&
      error.exitCode === EXIT_CODES.usageError
  );
  assert.throws(() => assertLegalOpTransition('SUCCEEDED', 'EXECUTING'), IllegalOpTransitionError);
  assert.throws(() => assertLegalOpTransition('BLOCKED_BY_POLICY', 'EXECUTING'), IllegalOpTransitionError);
  assert.throws(() => assertLegalOpTransition('POSTCONDITION_MISMATCH', 'EXECUTING'), IllegalOpTransitionError);
});

test('terminal states have no exits at all', () => {
  for (const state of TERMINAL_OP_STATES) {
    assert.deepEqual([...LEGAL_OP_TRANSITIONS[state]], [], `${state} must be absorbing`);
  }
});

test('every state appears as a key of the transition table', () => {
  for (const state of OP_STATES) {
    assert.ok(Array.isArray(LEGAL_OP_TRANSITIONS[state]));
  }
});

test('isOpState narrows only known lifecycle values', () => {
  assert.equal(isOpState('EXECUTING'), true);
  assert.equal(isOpState('NOT_A_STATE'), false);
  assert.equal(isOpState(undefined), false);
  assert.equal(isOpState(42), false);
});
