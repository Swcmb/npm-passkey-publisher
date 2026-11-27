// SPDX-License-Identifier: GPL-3.0-or-later

export const EXIT_CODES = Object.freeze({
  success: 0,
  operationalFailure: 1,
  usageError: 2,
  policyBlock: 3,
  userActionRequired: 4
});

export type ExitCodeClass =
  | 'verified success'
  | 'operational failure'
  | 'usage/configuration error'
  | 'policy/security block'
  | 'user action required or outcome unresolved';

export type ExitCodeCategory = 'success' | 'operational' | 'usage' | 'policy' | 'unresolved';

const CLASS_TO_CODE: Record<ExitCodeClass, number> = {
  'verified success': EXIT_CODES.success,
  'operational failure': EXIT_CODES.operationalFailure,
  'usage/configuration error': EXIT_CODES.usageError,
  'policy/security block': EXIT_CODES.policyBlock,
  'user action required or outcome unresolved': EXIT_CODES.userActionRequired
};

const CATEGORY_TO_CODE: Record<ExitCodeCategory, number> = {
  success: EXIT_CODES.success,
  operational: EXIT_CODES.operationalFailure,
  usage: EXIT_CODES.usageError,
  policy: EXIT_CODES.policyBlock,
  unresolved: EXIT_CODES.userActionRequired
};

export function exitCodeFor(codeClass: ExitCodeClass): number {
  return CLASS_TO_CODE[codeClass];
}

export function classifyExitCode(category: ExitCodeCategory): number {
  return CATEGORY_TO_CODE[category];
}
