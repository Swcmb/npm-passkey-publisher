#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createAuthRouteContext } from './auth-edge.js';
import { createPasskeyAuthRouteContext } from './auth-passkey-edge.js';
import { createCatalogNpmExecutor } from './batch-executor.js';
import { createBatchPlanRouteContext } from './batch-plan-edge.js';
import { effectiveConfigPath, validateConfigText, type Config } from './config.js';
import { routeCommand, type RouteContext, type RouteResult } from './commands.js';
import { createDoctorInputs } from './doctor-edge.js';
import { createExecRouteContext, createRecordingNpmProcessRunner } from './exec-edge.js';
import { EXIT_CODES } from './exit-codes.js';
import { createHumanGatedExecutor } from './human-gated-executor.js';
import { createRealNpmPtyRunner } from './npm-pty-runner.js';
import { createReadOnlyRegistryBoundary } from './registry-read-boundary.js';
import { challengeRunOptionsFromEnv, runRealChallenge } from './real-challenge.js';
import { approvalFromEnv as writeApprovalFromEnv, createApprovedArgvProvider } from './write-argv-approval.js';
import { BATCH_WRITE_ENV, createWritePathRouter, writePathPolicyFromEnv } from './write-path-router.js';
import { createPublishRouteContext } from './publish-edge.js';
import { createScanRouteContext } from './scan-edge.js';
import { createStageCliAdapter } from './stage-cli-adapter.js';
import { createStageApprovePreWriteCheck } from './stage-approve-prewrite-check.js';
import { createNpmStageProbe } from './stage-probe.js';
import { createRealNpmSpawnRunner } from './npm-spawn-runner.js';
import { createReadOnlyTrustBoundary } from './trust-read-adapter.js';
import {
  createStageApproveRouteContext,
  createStageDownloadRouteContext,
  createStageInspectRouteContext,
  createStageListRouteContext,
  createStageRejectRouteContext
} from './stage-edge.js';
import {
  createBatchRunRouteContext,
  createBatchRunWithExecutorContext,
  createCancelRouteContext,
  createResumeRouteContext
} from './scheduler-edge.js';
import { createStatusOverviewInputs, createStatusRouteContext } from './status-edge.js';
import {
  createTrustApplyRouteContext,
  createTrustListRouteContext,
  createTrustRevokeRouteContext
} from './trust-edge.js';
import {
  createWorkflowGenerateRouteContext,
  workflowWriteOptionsFromEnv
} from './workflow-edge.js';
import { createFsWorkflowWriteBoundary } from './workflow-writer.js';

export interface CliSinks {
  writeStdout: (text: string) => void;
  writeStderr: (text: string) => void;
}

function defaultSinks(): CliSinks {
  return {
    writeStdout: (text) => process.stdout.write(text),
    writeStderr: (text) => process.stderr.write(text)
  };
}

function defaultConfigRead(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

const BATCH_APPROVAL_ENV = 'NPM_PASSKEY_BATCH_APPROVAL';
const BATCH_EXEC_ENV = 'NPM_PASSKEY_BATCH_EXEC';
const BATCH_RECONCILE_ENV = 'NPM_PASSKEY_BATCH_RECONCILE';
/**
 * Absolute path to the operator's own candidate tarball for a batch Stage
 * approve. Supplying it enables the real byte-identity preflight; omitting it
 * keeps the refusing default.
 */
const STAGE_ARTIFACT_ENV = 'NPM_PASSKEY_STAGE_ARTIFACT';
/** Opt-in to a real read-only `npm trust list --json` boundary for `trust list`. */
const REAL_TRUST_ENV = 'NPM_PASSKEY_REAL_TRUST';
/** Package filter for the real trust list route; `trust list` itself has no argv. */
const TRUST_PACKAGE_ENV = 'NPM_PASSKEY_TRUST_PACKAGE';
// BATCH_WRITE_ENV and WRITE_APPROVAL_ENV are exported from their modules (single source of truth).
const CONFIG_PATH_ENV = 'NPM_PASSKEY_CONFIG_PATH';
const REAL_EXEC_ENV = 'NPM_PASSKEY_REAL_EXEC';
const REAL_STAGE_ENV = 'NPM_PASSKEY_REAL_STAGE';

/** The status overview reads config through the same explicit path boundary as setup. */
function statusConfigRead(path: string): string | undefined {
  return defaultConfigRead(process.env[CONFIG_PATH_ENV] || path);
}

/**
 * Doctor probe mode comes from the same config path as setup/status. An absent
 * or invalid file yields an empty config, which keeps the offline default.
 */
function doctorConfig(): Config {
  const configPath = effectiveConfigPath(process.env[CONFIG_PATH_ENV]);
  const validation = validateConfigText('', () => defaultConfigRead(configPath));
  return validation.ok ? validation.config : ({} as Config);
}

/** The public CLI supplies approval only through an explicit injected env boundary. */
function approvalFromEnv(): unknown {
  const raw = process.env[BATCH_APPROVAL_ENV];
  if (raw === undefined || raw === '') return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Opt-in real read-only Stage boundary for `stage list`/`stage inspect`
 * (behind NPM_PASSKEY_REAL_STAGE=1). `allowWrites:false` keeps every write
 * unreachable, so even the real adapter can only read `npm stage list/view`.
 */
function realStageDeps(): { stageBoundary: ReturnType<typeof createStageCliAdapter>; executionMode: 'real-local' } {
  return {
    stageBoundary: createStageCliAdapter({
      runner: createRealNpmPtyRunner(),
      executionMode: 'real-local',
      allowWrites: false
    }),
    executionMode: 'real-local'
  };
}

async function buildRouteContext(args: readonly string[]): Promise<RouteContext | undefined> {
  const isSetup = args[0] === 'setup' && args.length >= 2 && !['--help', '-h'].includes(args[1] ?? '');
  const isConfigValidate = args[0] === 'config' && args[1] === 'validate';
  const isBatchRun = args[0] === 'batch' && args[1] === 'run' && args.length === 2;
  const isResume = args[0] === 'resume' && args.length === 2;
  const isCancel = args[0] === 'cancel' && args.length === 2;
  const isDoctor = args[0] === 'doctor' && args.length === 1;
  const isAuth = args[0] === 'auth' && (args[1] === 'list' || args[1] === 'test');
  // Deliberately narrower than isAuth: only the exact two-token shape opens the
  // opt-in real-reader gate, and it is never swallowed by createAuthRouteContext().
  const isKeepassRead = args[0] === 'auth' && args[1] === 'keepass-read' && args.length === 2;
  const isAuthPasskey = args[0] === 'auth' && args[1] === 'passkey' && args.length === 2;
  // `auth challenge -- <npm args>` is the only shape that may run a real 2FA
  // ceremony, and only with NPM_PASSKEY_REAL_CHALLENGE=1 (checked in the edge).
  const isAuthChallenge = args[0] === 'auth' && args[1] === 'challenge' && args[2] === '--' && args.length >= 4;
  const isExec = args[0] === 'exec' && args[1] === '--' && args.length >= 3;
  const isScan = args[0] === 'scan' && args.length >= 2 && !['--help', '-h'].includes(args[1] ?? '');
  const isBatchPlan = args[0] === 'batch' && args[1] === 'plan' && args.length === 3;
  const isPublish = args[0] === 'publish'
    && args.length === 3
    && ['bootstrap', 'stage', 'direct'].includes(args[1] ?? '')
    && !['--help', '-h'].includes(args[2] ?? '');
  const isStageList = args[0] === 'stage' && args[1] === 'list' && args.length === 2;
  // `stage download <id>` is canonical-only (no bare hidden alias is registered
  // in the command table). Matching only the canonical shape here avoids
  // building a real npm-download context for an unregistered `download <id>`
  // invocation, which routeCommand would then reject as an unknown command.
  const isStageDownload = args[0] === 'stage' && args[1] === 'download'
    && args.length === 3 && !['--help', '-h'].includes(args[2] ?? '');
  const isStageWithId = (operation: 'inspect' | 'approve' | 'reject'): boolean => (
    (args[0] === 'stage' && args[1] === operation && args.length === 3 && !['--help', '-h'].includes(args[2] ?? ''))
    || (args[0] === operation && args.length === 2 && !['--help', '-h'].includes(args[1] ?? ''))
  );
  const isTrustList = (args[0] === 'trust' && args[1] === 'list' && args.length === 2)
    || (args[0] === 'list' && args.length === 1);
  const isTrustWithPackage = (operation: 'apply' | 'verify' | 'revoke'): boolean => (
    (args[0] === 'trust' && args[1] === operation && args.length === 3 && !['--help', '-h'].includes(args[2] ?? ''))
    || (args[0] === operation && args.length === 2 && !['--help', '-h'].includes(args[1] ?? ''))
  );
  const isWorkflowGenerate = args[0] === 'workflow' && args[1] === 'generate' && args.length === 2;
  // Only the four available read-only shapes may open the state backend, and
  // every one of them goes through the existing readOnly/fail-closed edge.
  const isNoArgStatus = args[0] === 'status' && args.length === 1;
  const isStatusInspection =
    isNoArgStatus ||
    (args[0] === 'status' && args.length === 2) ||
    (args[0] === 'verify' && args.length === 2 && args[1] !== '--batch') ||
    (args[0] === 'verify' && args[1] === '--batch' && args.length === 3);

  if (isStatusInspection) {
    const statusContext = createStatusRouteContext();
    if (isNoArgStatus) {
      // Edge-only snapshot building: pure validation plus local doctor inputs,
      // no secret access, no registry call, no writable store. Offline doctor
      // mode spawns no process; opt-in probeMode: 'local' runs bounded probes.
      return {
        ...statusContext,
        statusOverview: createStatusOverviewInputs({
          configRead: statusConfigRead,
          doctorInputs: createDoctorInputs(doctorConfig())
        })
      };
    }
    return statusContext;
  }
  if (isKeepassRead) {
    return {
      keepassRead: {
        configText: defaultConfigRead(process.env[CONFIG_PATH_ENV] ?? effectiveConfigPath()),
        keyfilePath: process.env.NPM_PASSKEY_KEEPASS_KEYFILE
      }
    };
  }
  if (isAuthPasskey) return createPasskeyAuthRouteContext();
  if (isAuthChallenge) {
    const npmArgs = args.slice(3);
    const opts = challengeRunOptionsFromEnv(process.env);
    return {
      challengeRun: await runRealChallenge(npmArgs, {
        enabled: opts.enabled,
        browser: opts.browser,
        timeoutMs: opts.timeoutMs
      })
    };
  }
  if (isAuth) return createAuthRouteContext();
  if (isExec) {
    // Phase A opt-in: NPM_PASSKEY_REAL_EXEC=1 launches the real local PTY
    // runner for catalog-only read-only shapes. Absent/other values keep the
    // recording boundary (fail-closed). No Registry auth or passkey ceremony.
    return createExecRouteContext(args, process.env, undefined, {
      realExec: process.env[REAL_EXEC_ENV] === '1'
    });
  }
  if (isScan) return createScanRouteContext(args);
  if (isBatchPlan) return createBatchPlanRouteContext(args);
  if (isPublish) return createPublishRouteContext(args);
  if (isStageList) {
    if (process.env[REAL_STAGE_ENV] !== '1') return createStageListRouteContext(args);
    return createStageListRouteContext(args, realStageDeps());
  }
  if (isStageWithId('inspect')) {
    if (process.env[REAL_STAGE_ENV] !== '1') return createStageInspectRouteContext(args);
    return createStageInspectRouteContext(args, realStageDeps());
  }
  if (isStageDownload) {
    if (process.env[REAL_STAGE_ENV] !== '1') return createStageDownloadRouteContext(args);
    return createStageDownloadRouteContext(args, realStageDeps());
  }
  if (isStageWithId('approve')) return createStageApproveRouteContext(args);
  if (isStageWithId('reject')) return createStageRejectRouteContext(args);
  if (isTrustList) {
    // Opt-in real read-only Trust discovery. Default stays recording/trapping;
    // apply/revoke remain unreachable in the adapter (FR-19).
    if (process.env[REAL_TRUST_ENV] !== '1') return createTrustListRouteContext(args);
    const trustPackage = process.env[TRUST_PACKAGE_ENV];
    return createTrustListRouteContext(args, {
      request: {
        ...(trustPackage === undefined || trustPackage.trim().length === 0 ? {} : { packageName: trustPackage }),
        boundaries: {
          trust: createReadOnlyTrustBoundary({
            enabled: true,
            runner: createRealNpmSpawnRunner()
          })
        }
      }
    });
  }
  if (isTrustWithPackage('apply')) return createTrustApplyRouteContext(args);
  // The public `trust verify` name stays a CLI-only alias: its read is the
  // real `trust list` boundary with a package filter, never a fabricated
  // npm trust verify subcommand.
  if (isTrustWithPackage('verify')) {
    const packageName = args[0] === 'trust' ? args[2] : args[1];
    return createTrustListRouteContext(['trust', 'list'], { request: { packageName } });
  }
  if (isTrustWithPackage('revoke')) return createTrustRevokeRouteContext(args);
  if (isWorkflowGenerate) {
    const writeOpts = workflowWriteOptionsFromEnv(process.env);
    if (!writeOpts.enabled) return createWorkflowGenerateRouteContext(args);
    return createWorkflowGenerateRouteContext(args, {
      write: {
        targetPath: writeOpts.targetPath,
        boundary: createFsWorkflowWriteBoundary(process.cwd())
      },
      allowWrite: true
    });
  }
  if (isBatchRun) {
    if (process.env[BATCH_EXEC_ENV] !== '1') {
      return createBatchRunRouteContext(args, { approval: approvalFromEnv() });
    }
    // Opt-in executor path: NPM_PASSKEY_REAL_EXEC=1 additionally chooses a real
    // local PTY runner; without it the bounded executor stays in recorded mode.
    // Only cataloged read-only shapes can execute; writes remain a manual gate.
    const realNpm = process.env[REAL_EXEC_ENV] === '1';
    const runner = realNpm ? createRealNpmPtyRunner() : createRecordingNpmProcessRunner().run;
    const executionMode = realNpm ? 'real-local' as const : 'recorded' as const;
    const readExecutor = createCatalogNpmExecutor({ runner, executionMode });
    // Opt-in write-path skeleton: NPM_PASSKEY_BATCH_WRITE=1 additionally routes
    // state-changing operations to a human-gated executor. The dual gate also
    // requires NPM_PASSKEY_REAL_CHALLENGE=1 (see writePathPolicyFromEnv). The
    // only argv source is an explicit NPM_PASSKEY_WRITE_APPROVAL document that
    // binds exact argv to operationId/catalogId/package; with no valid document
    // the provider is undefined and every write stays blockedByPolicy. The CLI
    // never derives argv from a manifest/catalog shape, and no passkey
    // confirmation is automated. Every real write still requires a human in
    // runRealChallenge.
    if (process.env[BATCH_WRITE_ENV] === '1') {
      const policy = writePathPolicyFromEnv(process.env);
      const argvProvider = createApprovedArgvProvider(writeApprovalFromEnv(process.env));
      // The Stage preflight needs both a real read-only probe and the operator's
      // own candidate tarball. Without the explicit artifact path the check
      // stays the refusing default, so nothing can be approved unverified.
      const stageArtifactPath = process.env[STAGE_ARTIFACT_ENV];
      const stagePreflight = stageArtifactPath === undefined || stageArtifactPath.trim().length === 0
        ? createStageApprovePreWriteCheck()
        : createStageApprovePreWriteCheck({
          probe: { inspect: createNpmStageProbe({ runner: createRealNpmSpawnRunner() }) },
          artifactPath: () => stageArtifactPath
        });
      const writeExecutor = createHumanGatedExecutor({
        allowWrites: policy.allowWrites,
        challenge: challengeRunOptionsFromEnv(process.env),
        ...(argvProvider === undefined ? {} : { argvProvider }),
        preWriteCheck: stagePreflight
      });
      return createBatchRunWithExecutorContext(args, {
        approval: approvalFromEnv(),
        executor: createWritePathRouter({ readExecutor, writeExecutor, policy }),
        executionMode
      });
    }
    return createBatchRunWithExecutorContext(args, {
      approval: approvalFromEnv(),
      executor: readExecutor,
      executionMode
    });
  }
  if (isResume) {
    if (process.env[BATCH_RECONCILE_ENV] !== '1') return createResumeRouteContext(args);
    // Read-only Registry reconciliation opt-in: NPM_PASSKEY_BATCH_RECONCILE=1
    // wires a real (read-only) `npm view` read-back boundary into the public
    // resume path so an UNKNOWN_OUTCOME can be resolved to
    // not-applied / applied-verified / applied-digest-mismatch. It never opens a
    // write path: only catalog registry-reads shapes are reconciled, and every
    // failure degrades to the fail-closed registry-unavailable verdict.
    const reconcile = createReadOnlyRegistryBoundary({
      runner: createRealNpmPtyRunner(),
      executionMode: 'real-local'
    }).reconcile;
    return createResumeRouteContext(args, { reconcile });
  }
  if (isCancel) return createCancelRouteContext(args);
  if (isSetup) {
    return {
      configPath: effectiveConfigPath(process.env.NPM_PASSKEY_CONFIG_PATH),
      configWrite: (path, text) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text, 'utf8');
      }
    };
  }
  if (isConfigValidate) {
    return {
      configRead: defaultConfigRead,
      effectiveConfigPath: effectiveConfigPath()
    };
  }
  if (isDoctor) {
    return { doctorInputs: createDoctorInputs(doctorConfig()) };
  }
  return undefined;
}

export async function runCli(args: readonly string[], sinks: CliSinks = defaultSinks()): Promise<number> {
  let context: RouteContext | undefined;
  try {
    context = await buildRouteContext(args);
    const result: RouteResult = routeCommand(args, context);
    if (result.stdout) sinks.writeStdout(result.stdout);
    if (result.stderr) sinks.writeStderr(result.stderr);
    return result.exitCode;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'unknown error';
    sinks.writeStderr(`OPERATIONAL FAILURE: ${message}\n`);
    return EXIT_CODES.operationalFailure;
  } finally {
    // Read-only status/verify edge: release the SQLite handle as soon as the
    // route has produced its result. Dispose failures must never mask the
    // already-computed exit code, so they are swallowed deliberately.
    try {
      context?.disposeStatusBackend?.();
    } catch {
      // ignore: exit code must survive dispose errors
    }
    try {
      context?.disposeSchedulerBackend?.();
    } catch {
      // ignore: exit code must survive dispose errors
    }
  }
}

const invokedDirectly = /cli\.(?:ts|js)$/.test(process.argv[1] ?? '');
if (invokedDirectly) {
  void (async (): Promise<void> => {
    process.exitCode = await runCli(process.argv.slice(2));
    // A real PTY ceremony can leave an OS handle (the Windows ConPTY conout
    // socket) that keeps the event loop alive after the work is done and the
    // result rendered. Schedule an explicit exit. The timer is unref'd, so it
    // never delays a command whose loop drains naturally; it only fires when a
    // stray handle would otherwise hang the process past the result.
    const forceExit = setTimeout(() => process.exit(process.exitCode ?? 0), 400);
    forceExit.unref();
  })();
}
