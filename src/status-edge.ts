// SPDX-License-Identifier: GPL-3.0-or-later
import { DatabaseSync } from 'node:sqlite';
import { SchedulerStore } from './scheduler-store.js';
import type { StatusReadModel } from './status-workflow.js';

/**
 * T-16 CLI edge for read-only status/verify inspection. The persisted
 * scheduler state database (T-11) structurally satisfies StatusReadModel, so
 * no adapter state machine is introduced: the store is handed through as-is
 * and every query stays read-only.
 */

export const STATUS_STATE_FILE_ENV = 'NPM_PASSKEY_STATE_FILE';
export const STATUS_DEBUG_ENV = 'NPM_PASSKEY_DEBUG';

export interface StatusRouteContext {
  statusBackend?: StatusReadModel;
  statusBackendError?: string;
  statusDebug: boolean;
}

export function createSqliteStatusReadModel(statePath: string): StatusReadModel {
  const connection = new DatabaseSync(statePath);
  return new SchedulerStore({ connection });
}

export function createStatusRouteContext(env: NodeJS.ProcessEnv = process.env): StatusRouteContext {
  const statusDebug = env[STATUS_DEBUG_ENV] === '1';
  const statePath = env[STATUS_STATE_FILE_ENV];
  if (statePath === undefined || statePath === '') {
    return { statusDebug };
  }
  try {
    return { statusBackend: createSqliteStatusReadModel(statePath), statusDebug };
  } catch (error) {
    return {
      statusBackendError: error instanceof Error ? error.message : String(error),
      statusDebug
    };
  }
}
