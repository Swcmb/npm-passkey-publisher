// SPDX-License-Identifier: GPL-3.0-or-later
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  type RegistryQueryBoundary,
  type RegistryQueryResult
} from './preflight.js';
import {
  createLocalFsBoundary,
  createLocalGitBoundary,
  createNativePackExecutor
} from './preflight-edge.js';
import { type ScanRequest } from './scan.js';

/**
 * C-3 CLI edge. Real local reads plus a deliberately OFFLINE registry-query
 * stand-in: scan never contacts a registry and never performs a remote write.
 * The only write is the explicitly requested local --output file.
 */

export const DEFAULT_SCAN_REGISTRY_URL = 'https://registry.npmjs.org/';

export interface OfflineRegistryQueryBoundary extends RegistryQueryBoundary {
  calls: Array<{ name: string; registryUrl: string }>;
}

export function createOfflineRegistryQueryBoundary(): OfflineRegistryQueryBoundary {
  const calls: OfflineRegistryQueryBoundary['calls'] = [];
  return {
    calls,
    query(name: string, registryUrl: string): RegistryQueryResult {
      calls.push({ name, registryUrl });
      // No registry protocol is implemented here. Offline/fail-closed answer:
      // availability stays "not-published"/"unknown" and is labelled as such
      // in the inventory; no socket is opened and nothing is written remotely.
      return { status: 'not-published' };
    }
  };
}

export interface ParsedScanArgs {
  packageDir: string;
  outputPath?: string;
}

export function parseScanArgs(args: readonly string[]): ParsedScanArgs {
  if (args.length === 2) return { packageDir: args[1] ?? '' };
  if (args.length === 4 && args[2] === '--output' && (args[3] ?? '').length > 0) {
    return { packageDir: args[1] ?? '', outputPath: args[3] };
  }
  throw new Error('SCAN USAGE ERROR: expected scan <dir> [--output <file>]');
}

export interface ScanRouteContext {
  scanInputs?: ScanRequest;
  scanInputsError?: string;
}

function writeLocalInventory(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, 'utf8');
}

export function createScanRouteContext(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env
): ScanRouteContext {
  let parsed: ParsedScanArgs;
  try {
    parsed = parseScanArgs(args);
  } catch (error) {
    return { scanInputsError: error instanceof Error ? error.message : String(error) };
  }
  const packageDir = parsed.packageDir;
  const scanInputs: ScanRequest = {
    packageDir,
    ...(parsed.outputPath === undefined ? {} : { outputPath: parsed.outputPath }),
    registryUrl: env.npm_config_registry ?? DEFAULT_SCAN_REGISTRY_URL,
    boundaries: {
      fs: createLocalFsBoundary(),
      pack: createNativePackExecutor(),
      git: createLocalGitBoundary({ cwd: packageDir }),
      registryQuery: createOfflineRegistryQueryBoundary(),
      writeOutput: writeLocalInventory
    }
  };
  return { scanInputs };
}
