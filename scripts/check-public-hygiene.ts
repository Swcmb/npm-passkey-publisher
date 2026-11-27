// SPDX-License-Identifier: GPL-3.0-or-later
import { execFileSync } from 'node:child_process';
import { normalize } from 'node:path';

const FORBIDDEN_PATTERNS: RegExp[] = [
  /(^|\/)AGENTS\.md$/i,
  /(^|\/)Prompt\.md$/i,
  /(^|\/)rules\//i,
  /npm-passkey-publisher-implementation-plan\.html$/i,
  /(^|\/)\.agents\//i,
  /(^|\/)\.env($|\.)/i,
  /(^|\/)secrets?($|\/)/i,
  /(^|\/)credentials?($|\/)/i,
  /(^|\/)node_modules\//i,
  /(^|\/)dist\//i
];

export function checkPublicHygiene(files: string[]): string[] {
  return files
    .map((file) => normalize(file).replace(/\\/g, '/'))
    .filter((file) => FORBIDDEN_PATTERNS.some((pattern) => pattern.test(file)))
    .map((file) => `${file}: forbidden public-hygiene pattern`);
}

function trackedFiles(root: string): string[] {
  const output = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' });
  return output.split('\0').filter(Boolean).map((file) => normalize(file));
}

function report(problems: string[]): void {
  if (problems.length === 0) {
    process.stdout.write('check:public-hygiene: ok\n');
    return;
  }
  for (const problem of problems) {
    process.stderr.write(`${problem}\n`);
  }
  process.exitCode = 1;
}

const entrypoint = process.argv[1];
if (entrypoint && entrypoint.endsWith('check-public-hygiene.ts')) {
  report(checkPublicHygiene(trackedFiles(process.cwd())));
}