// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from 'node:fs';
import { validateManifestText, type PlanManifestRequest } from './manifest.js';

/**
 * C-6 CLI edge for `batch plan <manifest>`.
 *
 * The only I/O here is a local manifest read. Validation and planning are pure;
 * the process and registry boundaries are recording stand-ins that throw if
 * touched, so an accidental write attempt is caught instead of performed.
 * No npm pack, network call, config mutation, or remote write is exposed.
 */

export interface BatchPlanEdgeOptions {
  readFile?: (path: string) => string;
}

export interface BatchPlanRouteContext {
  batchPlanInputs?: PlanManifestRequest;
  batchPlanInputsError?: string;
  /** Validation exit code carried through the route (policy block versus usage error). */
  batchPlanInputsExitCode?: number;
  /** Calls captured by the recording boundaries; no process or remote call is made. */
  calls?: string[];
}

export function parseBatchPlanArgs(args: readonly string[]): string {
  if (
    args.length !== 3 ||
    args[0] !== 'batch' ||
    args[1] !== 'plan' ||
    (args[2] ?? '').trim().length === 0
  ) {
    throw new Error('BATCH PLAN USAGE ERROR: expected batch plan <manifest> with a non-empty manifest path');
  }
  return args[2] as string;
}

export function createBatchPlanRouteContext(
  args: readonly string[],
  options: BatchPlanEdgeOptions = {}
): BatchPlanRouteContext {
  let manifestPath: string;
  try {
    manifestPath = parseBatchPlanArgs(args);
  } catch (error) {
    return {
      batchPlanInputsError: error instanceof Error ? error.message : String(error),
      calls: []
    };
  }

  const calls: string[] = [];
  const record = (name: string): never => {
    calls.push(name);
    throw new Error(`${name} reached a write boundary`);
  };
  const recordSpawn: (...args: unknown[]) => never = () => record('spawn');
  const recordRegistry = {
    publish: (): never => record('registry.publish'),
    write: (): never => record('registry.write')
  };

  let text: string;
  try {
    const readFile = options.readFile ?? ((path: string) => readFileSync(path, 'utf8'));
    text = readFile(manifestPath);
  } catch {
    // The filesystem error embeds the caller-supplied path, so it is never echoed.
    return {
      batchPlanInputsError: 'BATCH PLAN USAGE ERROR: unable to read the local manifest path',
      calls
    };
  }

  const validation = validateManifestText(text, { spawn: recordSpawn, registry: recordRegistry });
  if (!validation.ok) {
    return {
      batchPlanInputsError: validation.error,
      batchPlanInputsExitCode: validation.exitCode,
      calls
    };
  }
  return {
    batchPlanInputs: {
      manifest: validation.manifest,
      spawn: recordSpawn,
      registry: recordRegistry
    },
    calls
  };
}
