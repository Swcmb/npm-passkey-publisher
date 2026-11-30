// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Bounded, fail-closed writer for a generated OIDC workflow template.
 *
 * This module never generates YAML and never claims a real OIDC publish. It
 * takes an already-generated + already-policy-checked template and writes it
 * through an injected boundary to a tightly constrained destination:
 *   - the destination must be inside `.github/workflows/`;
 *   - the basename must be a single safe YAML filename (no traversal, no
 *     absolute path, no separators, no secret sentinel);
 *   - the YAML is re-checked with checkGeneratedWorkflow before any write;
 *   - writes are opt-in via `allowWrite`, otherwise the default is a
 *     recording boundary that performs no filesystem mutation;
 *   - an existing file is never overwritten unless `overwriteExisting` is
 *     explicitly true;
 *   - the result is labeled `generated-template-only` and the real OIDC
 *     publish gate stays PENDING/manual regardless of the write.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, posix, resolve, sep } from 'node:path';
import { EXIT_CODES } from './exit-codes.js';
import {
  checkGeneratedWorkflow,
  GENERATED_TEMPLATE_ONLY,
  type WorkflowPolicy
} from './oidc-workflow.js';
import { containsSecret, redact } from './redact.js';

export const WORKFLOW_WRITE_ENV = 'NPM_PASSKEY_WORKFLOW_WRITE';
export const WORKFLOW_PATH_ENV = 'NPM_PASSKEY_WORKFLOW_PATH';
export const WORKFLOW_DIR = '.github/workflows';

const SAFE_FILENAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*\.ya?ml$/;
const ALLOWLISTED_DIR_PREFIX = `${WORKFLOW_DIR}/`;

export interface WorkflowWriteBoundary {
  /** True when the target file already exists. */
  exists(path: string): boolean;
  /** Create parent directories and write the file (recording impls no-op). */
  write(path: string, text: string): void;
}

export interface WorkflowWriteRequest {
  readonly yaml: string;
  readonly policy: WorkflowPolicy;
  /** Repo-relative destination, e.g. `.github/workflows/stage-publish.yml`. */
  readonly targetPath: string;
  /** Explicit opt-in; default false means recording-only. */
  readonly allowWrite?: boolean;
  /** Explicit opt-in to replace an existing file; default false. */
  readonly overwriteExisting?: boolean;
}

export interface WorkflowWriteSuccess {
  readonly ok: true;
  readonly state: typeof GENERATED_TEMPLATE_ONLY;
  readonly path: string;
  readonly mode: 'written' | 'recorded';
  readonly realWrite: 'FILESYSTEM' | 'NONE';
  readonly manualGate: 'PENDING';
  readonly message: string;
}

export interface WorkflowWriteFailure {
  readonly ok: false;
  readonly exitCode: number;
  readonly error: string;
}

export type WorkflowWriteResult = WorkflowWriteSuccess | WorkflowWriteFailure;

function fail(exitCode: number, detail: string): WorkflowWriteFailure {
  return { ok: false, exitCode, error: redact(detail) };
}

/**
 * Validate a repo-relative target path. Accepts POSIX-style `.github/workflows/`
 * paths only; rejects absolute paths, drive letters, backslashes, `..`
 * segments, nested directories and non-YAML filenames.
 */
export function validateWorkflowTargetPath(targetPath: unknown): string | undefined {
  if (typeof targetPath !== 'string' || targetPath.length === 0 || containsSecret(targetPath)) {
    return undefined;
  }
  if (targetPath.includes('\\') || targetPath.includes('\0')) return undefined;
  const normalized = posix.normalize(targetPath);
  if (normalized !== targetPath) return undefined;
  if (!normalized.startsWith(ALLOWLISTED_DIR_PREFIX)) return undefined;
  const rest = normalized.slice(ALLOWLISTED_DIR_PREFIX.length);
  if (rest.length === 0 || rest.includes('/')) return undefined;
  if (!SAFE_FILENAME_PATTERN.test(rest)) return undefined;
  return normalized;
}

/** Recording boundary: records intent but performs no filesystem mutation. */
export function createRecordingWorkflowWriteBoundary(calls: string[] = []): WorkflowWriteBoundary & {
  readonly calls: string[];
} {
  return {
    calls,
    exists: (): boolean => false,
    write: (path, text): void => {
      calls.push(`write:${path}:${text.length}`);
    }
  };
}

/**
 * Real filesystem boundary. It is only reached after every policy gate has
 * passed and `allowWrite` is true; it is created by the composition root, not
 * by the public CLI by default.
 */
export function createFsWorkflowWriteBoundary(
  rootDir: string
): WorkflowWriteBoundary {
  const root = resolve(rootDir);
  const withinRoot = (target: string): string => {
    const absolute = resolve(root, ...target.split('/'));
    if (absolute !== root && !absolute.startsWith(root + sep)) {
      throw new Error('WORKFLOW WRITE POLICY BLOCK: target escapes the repository root');
    }
    return absolute;
  };
  return {
    exists: (target): boolean => existsSync(withinRoot(target)),
    write: (target, text): void => {
      const absolute = withinRoot(target);
      mkdirSync(dirname(absolute), { recursive: true });
      writeFileSync(absolute, text, 'utf8');
    }
  };
}

export function writeGeneratedWorkflow(
  request: WorkflowWriteRequest,
  boundary: WorkflowWriteBoundary
): WorkflowWriteResult {
  const target = validateWorkflowTargetPath(request.targetPath);
  if (target === undefined) {
    return fail(
      EXIT_CODES.policyBlock,
      'WORKFLOW WRITE POLICY BLOCK: target must be a single safe .yml/.yaml file directly inside .github/workflows/'
    );
  }
  if (request.allowWrite !== true) {
    return {
      ok: true,
      state: GENERATED_TEMPLATE_ONLY,
      path: target,
      mode: 'recorded',
      realWrite: 'NONE',
      manualGate: 'PENDING',
      message: 'recording-only: no file was written; set the explicit write opt-in to persist the template'
    };
  }

  // Re-run the fail-closed policy checker immediately before any write so a
  // mutated template can never bypass the generator's checks.
  const check = checkGeneratedWorkflow(request.yaml, request.policy);
  if (!check.ok) {
    return fail(check.exitCode, `WORKFLOW WRITE POLICY BLOCK: ${check.error}`);
  }

  let exists: boolean;
  try {
    exists = boundary.exists(target);
  } catch (error) {
    return fail(
      EXIT_CODES.operationalFailure,
      `WORKFLOW WRITE OPERATIONAL FAILURE: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (exists && request.overwriteExisting !== true) {
    return fail(
      EXIT_CODES.policyBlock,
      'WORKFLOW WRITE POLICY BLOCK: target already exists; explicit overwriteExisting opt-in is required'
    );
  }

  try {
    boundary.write(target, request.yaml);
  } catch (error) {
    return fail(
      EXIT_CODES.operationalFailure,
      `WORKFLOW WRITE OPERATIONAL FAILURE: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  return {
    ok: true,
    state: GENERATED_TEMPLATE_ONLY,
    path: target,
    mode: 'written',
    realWrite: 'FILESYSTEM',
    manualGate: 'PENDING',
    message: 'generated-template-only written to a bounded .github/workflows/ path; no Actions run, no real OIDC publish; the real publish gate stays PENDING/manual'
  };
}
