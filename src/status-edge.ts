// SPDX-License-Identifier: GPL-3.0-or-later
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { STATUS_STATE_FILE_ENV } from './commands.js';
import { validateConfigText, type ConfigRead } from './config.js';
import type { DoctorProbeInputs } from './doctor.js';
import { EXIT_CODES } from './exit-codes.js';
import { SchedulerStore } from './scheduler-store.js';
import type {
  StatusOverviewConfig,
  StatusOverviewCredential,
  StatusOverviewEdgeInputs,
  StatusOverviewReadModel,
  VerifyGate
} from './status-workflow.js';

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
  statusBackend?: StatusOverviewReadModel;
  statusBackendError?: string;
  statusDebug: boolean;
  /** Optional Registry read-back gate; absent means real postconditions stay PENDING. */
  verifyGate?: VerifyGate;
  disposeStatusBackend?: () => void;
}

export interface StatusOverviewEdgeOptions {
  configText?: string;
  configRead?: ConfigRead;
  doctorInputs?: DoctorProbeInputs;
  at?: string;
}

/**
 * Builds the non-secret snapshots consumed by the pure status overview. The
 * config reader is injected by the CLI edge (or a test); credential states come
 * from the local doctor probes, which are candidate-only in offline mode and
 * never read a secret value or contact an account.
 */
export function createStatusOverviewInputs(options: StatusOverviewEdgeOptions): StatusOverviewEdgeInputs {
  const at = options.at ?? new Date().toISOString();
  const validation = validateConfigText(
    options.configText ?? '',
    options.configRead ?? (() => undefined)
  );
  const config: StatusOverviewConfig = validation.ok
    ? {
      state: 'AVAILABLE',
      registryUrl: validation.config.registryUrl,
      publishMode: validation.config.publishMode,
      trustPermission: validation.config.trustPermission,
      writeConcurrency: validation.config.writeConcurrency,
      evidenceSource: 'local',
      at
    }
    : {
      state: validation.exitCode === EXIT_CODES.policyBlock
        ? 'REJECTED'
        : validation.exitCode === EXIT_CODES.usageError
          ? 'UNAVAILABLE'
          : 'INVALID',
      evidenceSource: 'none',
      at,
      detail: validation.error,
      exitCode: validation.exitCode
    };
  const doctor = options.doctorInputs;
  const credentials: StatusOverviewCredential[] = doctor === undefined ? [] : ([
    'npmLogin', 'npmWhoami', 'credentialChallenge'
  ] as const).map((name) => ({
    name,
    state: doctor[name].state,
    evidence: doctor[name].evidence ?? 'none',
    at,
    detail: doctor[name].detail
  }));
  return { config, credentials };
}

export function createSqliteStatusReadModel(statePath: string): { readModel: StatusOverviewReadModel; dispose(): void } {
  const connection = new DatabaseSync(statePath, { readOnly: true });
  return {
    readModel: new SchedulerStore({ connection }),
    dispose: () => {
      connection.close();
    }
  };
}

export function createStatusRouteContext(
  env: NodeJS.ProcessEnv = process.env,
  verifyGate?: VerifyGate
): StatusRouteContext {
  const statusDebug = env[STATUS_DEBUG_ENV] === '1';
  const statePath = env[STATUS_STATE_FILE_ENV];
  if (statePath === undefined || statePath === '') {
    return { statusDebug, verifyGate };
  }
  if (!existsSync(statePath)) {
    return { statusDebug, verifyGate, statusBackendError: `state file does not exist: ${statePath}` };
  }
  try {
    const { readModel, dispose } = createSqliteStatusReadModel(statePath);
    return { statusBackend: readModel, statusDebug, verifyGate, disposeStatusBackend: dispose };
  } catch (error) {
    return {
      statusBackendError: error instanceof Error ? error.message : String(error),
      statusDebug,
      verifyGate
    };
  }
}
