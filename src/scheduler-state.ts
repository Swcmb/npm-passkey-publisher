// SPDX-License-Identifier: GPL-3.0-or-later
import { EXIT_CODES } from './exit-codes.js';

/**
 * FR-14 non-secret lifecycle states. UNKNOWN_OUTCOME is NOT in the terminal set:
 * it halts automatic scheduling (no blind retry), but its only legal exits are
 * reconciliation-driven transitions performed by the scheduler on resume.
 */
export const OP_STATES = [
  'DISCOVERED',
  'PREFLIGHT_OK',
  'AUTH_PENDING',
  'AUTHENTICATED',
  'EXECUTING',
  'VERIFYING',
  'SUCCEEDED',
  'FAILED',
  'NEEDS_USER_ACTION',
  'BLOCKED_BY_POLICY',
  'UNKNOWN_OUTCOME',
  'POSTCONDITION_MISMATCH',
  'SKIPPED'
] as const;

export type OpState = (typeof OP_STATES)[number];

export const TERMINAL_OP_STATES: readonly OpState[] = [
  'SUCCEEDED',
  'FAILED',
  'NEEDS_USER_ACTION',
  'BLOCKED_BY_POLICY',
  'POSTCONDITION_MISMATCH',
  'SKIPPED'
] as const;

/**
 * Legal-transitions-only table. BLOCKED_BY_POLICY and POSTCONDITION_MISMATCH are
 * absorbing: no automatic retry, rollback, or republish is representable.
 */
export const LEGAL_OP_TRANSITIONS: Readonly<Record<OpState, readonly OpState[]>> = Object.freeze({
  DISCOVERED: Object.freeze(['PREFLIGHT_OK', 'AUTH_PENDING', 'BLOCKED_BY_POLICY', 'SKIPPED', 'FAILED'] as const),
  PREFLIGHT_OK: Object.freeze(['AUTH_PENDING', 'EXECUTING', 'BLOCKED_BY_POLICY', 'SKIPPED', 'FAILED'] as const),
  AUTH_PENDING: Object.freeze(['AUTHENTICATED', 'NEEDS_USER_ACTION', 'BLOCKED_BY_POLICY', 'SKIPPED', 'FAILED'] as const),
  AUTHENTICATED: Object.freeze(['EXECUTING', 'NEEDS_USER_ACTION', 'BLOCKED_BY_POLICY', 'SKIPPED', 'FAILED'] as const),
  EXECUTING: Object.freeze([
    'VERIFYING',
    'SUCCEEDED',
    'FAILED',
    'NEEDS_USER_ACTION',
    'UNKNOWN_OUTCOME',
    'POSTCONDITION_MISMATCH',
    'BLOCKED_BY_POLICY',
    'SKIPPED'
  ] as const),
  VERIFYING: Object.freeze(['SUCCEEDED', 'FAILED', 'UNKNOWN_OUTCOME', 'POSTCONDITION_MISMATCH'] as const),
  UNKNOWN_OUTCOME: Object.freeze([
    'EXECUTING',
    'VERIFYING',
    'SUCCEEDED',
    'POSTCONDITION_MISMATCH',
    'NEEDS_USER_ACTION'
  ] as const),
  SUCCEEDED: Object.freeze([] as const),
  FAILED: Object.freeze([] as const),
  NEEDS_USER_ACTION: Object.freeze([] as const),
  BLOCKED_BY_POLICY: Object.freeze([] as const),
  POSTCONDITION_MISMATCH: Object.freeze([] as const),
  SKIPPED: Object.freeze([] as const)
});

export class IllegalOpTransitionError extends Error {
  public readonly from: OpState;
  public readonly to: OpState;
  public readonly exitCode: number;

  public constructor(from: OpState, to: OpState) {
    super(`ILLEGAL OP TRANSITION: ${from} -> ${to} is not a legal lifecycle transition`);
    this.name = 'IllegalOpTransitionError';
    this.from = from;
    this.to = to;
    this.exitCode = EXIT_CODES.usageError;
  }
}

export function isOpState(value: unknown): value is OpState {
  return typeof value === 'string' && (OP_STATES as readonly string[]).includes(value);
}

export function isTerminalOpState(state: OpState): boolean {
  return (TERMINAL_OP_STATES as readonly string[]).includes(state);
}

export function assertLegalOpTransition(from: OpState, to: OpState): void {
  if (!(LEGAL_OP_TRANSITIONS[from] as readonly string[]).includes(to)) {
    throw new IllegalOpTransitionError(from, to);
  }
}
