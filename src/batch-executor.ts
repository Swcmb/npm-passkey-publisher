// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Bounded real OperationExecutor for the batch scheduler.
 *
 * Executes ONLY catalog-supported, read-only, batchable shapes through the
 * managed npm-exec boundary. State-changing, destructive, unsupported and
 * manual-only shapes are blocked by policy. No Registry authentication,
 * passkey ceremony, config mutation or authenticated write is reachable.
 */
import { EXIT_CODES } from './exit-codes.js';
import {
  NPM_COMMAND_CATALOG,
  runNpmExec,
  type NpmCommandCatalogEntry,
  type NpmProcessRunner
} from './npm-exec.js';
import { redact } from './redact.js';
import type { ExecuteRequest, ExecuteResult, OperationExecutor } from './scheduler.js';

export interface BatchExecutorOptions {
  /** Runner injected by the edge; a recording stand-in keeps the default fail-closed. */
  readonly runner: NpmProcessRunner;
  /** 'recorded' never launches a process; 'real-local' is an explicit opt-in. */
  readonly executionMode: 'recorded' | 'real-local';
  readonly catalog?: readonly NpmCommandCatalogEntry[];
  readonly env?: Readonly<Record<string, string>>;
}

function resolveArgs(entry: NpmCommandCatalogEntry, packageName: string | undefined): string[] | undefined {
  const shape = entry.shapes[0];
  if (shape === undefined) return undefined;
  const args: string[] = [];
  for (const token of shape) {
    if (token === '<package>') {
      if (packageName === undefined || packageName.length === 0) return undefined;
      args.push(packageName);
    } else {
      args.push(token);
    }
  }
  return args;
}

function blocked(summary: string): ExecuteResult {
  return Object.freeze({ outcome: 'blockedByPolicy' as const, summary });
}

export function createCatalogNpmExecutor(options: BatchExecutorOptions): OperationExecutor {
  const catalogById = new Map(
    (options.catalog ?? NPM_COMMAND_CATALOG).map((entry) => [entry.id, entry])
  );
  return Object.freeze({
    async execute(request: ExecuteRequest): Promise<ExecuteResult> {
      const entry = catalogById.get(request.catalogId);
      if (entry === undefined) return blocked(`catalog entry ${request.catalogId} is unknown`);
      if (entry.status !== 'supported') return blocked(`catalog entry ${entry.id} is unsupported`);
      if (entry.riskClass !== 'read-only') return blocked(`catalog entry ${entry.id} is not read-only`);
      if (!entry.batchable) return blocked(`catalog entry ${entry.id} is not batchable`);
      const args = resolveArgs(entry, request.packageName);
      if (args === undefined) return blocked(`catalog entry ${entry.id} requires a package name`);
      try {
        const result = runNpmExec({
          args,
          env: options.env ?? {},
          npmProcessRunner: options.runner,
          executionMode: options.executionMode
        });
        if (!result.ok) {
          const outcome = result.exitCode === EXIT_CODES.policyBlock ? 'blockedByPolicy' : 'failed';
          return Object.freeze({ outcome, summary: redact(result.error) });
        }
        const text = result.stdout.join(' ').trim();
        return Object.freeze({
          outcome: 'succeeded' as const,
          summary: text.length > 0 ? redact(text) : redact(result.note)
        });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'unknown executor error';
        return Object.freeze({ outcome: 'failed' as const, summary: redact(message) });
      }
    }
  });
}
