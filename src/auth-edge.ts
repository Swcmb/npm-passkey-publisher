// SPDX-License-Identifier: GPL-3.0-or-later
import {
  createAuthSelfTestDependencies,
  listAuthProviders,
  runAuthSelfTest,
  type AuthInventory,
  type AuthSelfTestReport
} from './auth.js';

export interface AuthRouteContext {
  authInventory?: AuthInventory;
  authSelfTest?: AuthSelfTestReport;
  authInputsError?: string;
}

/**
 * C-4 CLI edge. Both routes are computed from pure local constants and
 * constructed observations. No credential store, subprocess, network, or
 * filesystem boundary is opened here; the real WebAuthn gate stays manual.
 */
export function createAuthRouteContext(): AuthRouteContext {
  try {
    return {
      authInventory: listAuthProviders(),
      authSelfTest: runAuthSelfTest(createAuthSelfTestDependencies())
    };
  } catch {
    return { authInputsError: 'local auth inputs are unavailable' };
  }
}
