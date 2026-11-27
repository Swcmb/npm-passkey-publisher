// SPDX-License-Identifier: GPL-3.0-or-later
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { STATUS_STATE_FILE_ENV } from './commands.js';
import { SchedulerStore } from './scheduler-store.js';
import type { StatusReadModel } from './status-workflow.js';

/**
 * T-16 CLI edge for read-only status/verify inspection. The persisted
 * scheduler state database (T-11) structurally satisfies StatusReadModel, so
 * no adapter state machine is introduced: the store is handed through as-is
 * and every query stays read-only. The edge is fail-closed: a missing state
 * file is an error (exit 2), NEVER a silently created empty database, and the
 * existing file is opened readOnly so no schema drift or write can happen from
 * a status/verify route.
 */

export const STATUS_DEBUG_ENV = 'NPM_PASSKEY_DEBUG';

export interface StatusRouteContext {
  statusBackend?: StatusReadModel;
  statusBackendError?: string;
  statusDebug: boolean;
  disposeStatusBackend?: () => void;
}

export function createSqliteStatusReadModel(statePath: string): { readModel: StatusReadModel; dispose(): void } {
  const connection = new DatabaseSync(statePath, { readOnly: true });
  return {
    readModel: new SchedulerStore({ connection }),
    dispose: () => {
      connection.close();
    }
  };
}

export function createStatusRouteContext(env: NodeJS.ProcessEnv = process.env): StatusRouteContext {
  const statusDebug = env[STATUS_DEBUG_ENV] === '1';
  const statePath = env[STATUS_STATE_FILE_ENV];
  if (statePath === undefined || statePath === '') {
    return { statusDebug };
  }
  if (!existsSync(statePath)) {
    return { statusDebug, statusBackendError: `state file does not exist: ${statePath}` };
  }
  try {
    const { readModel, dispose } = createSqliteStatusReadModel(statePath);
    return { statusBackend: readModel, statusDebug, disposeStatusBackend: dispose };
  } catch (error) {
    return {
      statusBackendError: error instanceof Error ? error.message : String(error),
      statusDebug
    };
  }
}
