// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from 'node:fs';
import { effectiveConfigPath } from './config.js';
import { routeCommand, type RouteResult } from './commands.js';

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

export function runCli(args: readonly string[], sinks: CliSinks = defaultSinks()): number {
  const isConfigValidate = args[0] === 'config' && args[1] === 'validate';
  const result: RouteResult = routeCommand(args, isConfigValidate ? {
    configRead: defaultConfigRead,
    effectiveConfigPath: effectiveConfigPath()
  } : undefined);
  if (result.stdout) sinks.writeStdout(result.stdout);
  if (result.stderr) sinks.writeStderr(result.stderr);
  return result.exitCode;
}

const invokedDirectly = process.argv[1]?.endsWith('cli.ts') ?? false;
if (invokedDirectly) {
  process.exitCode = runCli(process.argv.slice(2));
}
