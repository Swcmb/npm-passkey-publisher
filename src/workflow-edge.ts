// SPDX-License-Identifier: GPL-3.0-or-later
import type { RouteContext, WorkflowResult } from './commands.js';
import { EXIT_CODES } from './exit-codes.js';
import { redact } from './redact.js';
import {
  checkGeneratedWorkflow,
  generateOidcWorkflow,
  GENERATED_TEMPLATE_ONLY,
  REAL_OIDC_PUBLISH_GATE,
  type OidcWorkflowInput
} from './oidc-workflow.js';
import {
  createRecordingWorkflowWriteBoundary,
  writeGeneratedWorkflow,
  WORKFLOW_PATH_ENV,
  WORKFLOW_WRITE_ENV,
  type WorkflowWriteBoundary
} from './workflow-writer.js';

/**
 * C-13 synchronous CLI edge for `workflow generate`.
 *
 * This is a PURE LOCAL generator: it reads a caller-supplied reviewed
 * full-SHA table from an explicit env boundary, runs the pure OIDC workflow
 * generator and its fail-closed static policy checker, and precomputes a
 * redacted report for the command renderer. The tool NEVER invents or fetches
 * Action SHAs, writes a file, spawns a process, runs GitHub Actions, or claims
 * a real OIDC publish. Every artifact is generated-template-only and the real
 * OIDC publish gate stays PENDING/manual. The env boundary exists so the CLI
 * cannot fabricate reviewed SHAs; programmatic `deps.input` exists for tests
 * and in-process callers.
 */

/** Env var carrying the caller-supplied OidcWorkflowInput as JSON. */
export const WORKFLOW_INPUT_ENV = 'NPM_PASSKEY_WORKFLOW_INPUT';

export interface WorkflowGenerateDeps {
  /** Caller/test-supplied input; takes precedence over the env boundary. */
  input?: unknown;
  /** Env-like source for the raw JSON input; defaults to process.env. */
  env?: Readonly<Record<string, string | undefined>>;
  /**
   * Optional bounded-write request. The CLI composition root supplies this
   * only when the explicit env gate is on; tests/programmatic callers may
   * inject a boundary. Absent => the pure no-write generator route.
   */
  write?: {
    readonly targetPath: string;
    readonly boundary?: WorkflowWriteBoundary;
  };
  /** Explicit opt-in flag; without it the write is recording-only. */
  allowWrite?: boolean;
  /** Explicit opt-in to replace an existing file. */
  overwriteExisting?: boolean;
}

function fail(detail: string, exitCode: number): RouteContext {
  return {
    workflowInputsError: redact(detail),
    workflowInputsExitCode: exitCode
  };
}

export function createWorkflowGenerateRouteContext(
  _args: readonly string[],
  deps: WorkflowGenerateDeps = {}
): RouteContext {
  const env = deps.env ?? process.env;
  let input: unknown = deps.input;

  if (input === undefined) {
    const raw = env[WORKFLOW_INPUT_ENV];
    if (raw === undefined || raw.trim().length === 0) {
      return fail(
        `workflow generate requires a caller-supplied reviewed full-SHA table in ${WORKFLOW_INPUT_ENV} (JSON); the tool never invents or fetches Action SHAs`,
        EXIT_CODES.usageError
      );
    }
    try {
      input = JSON.parse(raw);
    } catch {
      return fail(`${WORKFLOW_INPUT_ENV} is not valid JSON`, EXIT_CODES.usageError);
    }
  }

  const generated = generateOidcWorkflow(input as OidcWorkflowInput);
  if (!generated.ok) {
    return fail(generated.error, generated.exitCode);
  }

  const workflow = generated.workflow;
  const checkPolicy = {
    reviewedActions: workflow.metadata.reviewedActions,
    publishMode: workflow.metadata.publishMode
  };
  const check = checkGeneratedWorkflow(workflow.yaml, checkPolicy);
  if (!check.ok) {
    return fail(check.error, check.exitCode);
  }

  const metadata = workflow.metadata;
  const result: WorkflowResult = {
    state: GENERATED_TEMPLATE_ONLY,
    exitCode: EXIT_CODES.success,
    message: 'local generated-template-only workflow; no file written, no Actions run, no real OIDC publish',
    yaml: workflow.yaml,
    packageName: metadata.packageName,
    registryScope: metadata.registryScope,
    trigger: {
      event: metadata.trigger.event,
      ...(metadata.trigger.branch === undefined ? {} : { branch: metadata.trigger.branch })
    },
    reviewedActions: metadata.reviewedActions.map((entry) => ({
      action: entry.action,
      sha: entry.sha
    })),
    runner: metadata.runner,
    permissions: {
      contents: metadata.permissions.contents,
      'id-token': metadata.permissions['id-token']
    },
    oidcMode: metadata.oidcMode,
    publishCommand: metadata.publishCommand,
    publishMode: metadata.publishMode,
    persistentWriteToken: metadata.persistentWriteToken,
    checks: check.checks.map((item) => ({ id: item.id, field: item.field, status: item.status })),
    realOidcPublishGate: {
      status: REAL_OIDC_PUBLISH_GATE.status,
      mode: REAL_OIDC_PUBLISH_GATE.mode,
      detail: REAL_OIDC_PUBLISH_GATE.detail
    },
    realWrite: 'NONE',
    manualGate: 'PENDING',
    note: 'caller-supplied reviewed full SHAs only; static checks never satisfy the manual real-OIDC gate'
  };

  if (deps.write !== undefined) {
    const boundary = deps.write.boundary ?? createRecordingWorkflowWriteBoundary();
    const written = writeGeneratedWorkflow(
      {
        yaml: workflow.yaml,
        policy: checkPolicy,
        targetPath: deps.write.targetPath,
        allowWrite: deps.allowWrite,
        overwriteExisting: deps.overwriteExisting
      },
      boundary
    );
    if (!written.ok) {
      return fail(written.error, written.exitCode);
    }
    result.writeResult = {
      state: written.state,
      path: written.path,
      mode: written.mode,
      realWrite: written.realWrite,
      manualGate: written.manualGate,
      message: written.message
    };
    result.realWrite = written.realWrite;
  }

  return { workflowResult: result };
}

/** Env-gated helper used only by the CLI composition root. */
export function workflowWriteOptionsFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env
): { enabled: boolean; targetPath: string } {
  return {
    enabled: env[WORKFLOW_WRITE_ENV] === '1',
    targetPath: env[WORKFLOW_PATH_ENV] ?? ''
  };
}
