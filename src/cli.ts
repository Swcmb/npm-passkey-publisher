// SPDX-License-Identifier: GPL-3.0-or-later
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

export function runCli(args: readonly string[], sinks: CliSinks = defaultSinks()): number {
  const result: RouteResult = routeCommand(args);
  if (result.stdout) sinks.writeStdout(result.stdout);
  if (result.stderr) sinks.writeStderr(result.stderr);
  return result.exitCode;
}

const invokedDirectly = process.argv[1]?.endsWith('cli.ts') ?? false;
if (invokedDirectly) {
  process.exitCode = runCli(process.argv.slice(2));
}
