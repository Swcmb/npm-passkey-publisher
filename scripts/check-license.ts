// SPDX-License-Identifier: GPL-3.0-or-later
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { normalize } from 'node:path';

const SPDX_NOTICE = 'SPDX-License-Identifier: GPL-3.0-or-later';
const SOURCE_EXTENSIONS = ['.cjs', '.cts', '.js', '.jsx', '.mjs', '.mts', '.ts', '.tsx'];

export interface LicenseCheckOptions {
  root: string;
  files: string[];
  readFile?: (path: string) => string;
}

export function checkLicense(options: LicenseCheckOptions): string[] {
  const readFile = options.readFile ?? ((path: string) => readFileSync(path, 'utf8'));
  const problems: string[] = [];

  if (!options.files.includes('LICENSE')) {
    problems.push('LICENSE: missing');
  } else if (!readFile('LICENSE').includes('GNU GENERAL PUBLIC LICENSE')) {
    problems.push('LICENSE: not the GNU GPL text');
  }

  for (const file of options.files) {
    if (file === 'LICENSE' || !SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension))) {
      continue;
    }
    if (!readFile(file).includes(SPDX_NOTICE)) {
      problems.push(`${file}: missing ${SPDX_NOTICE}`);
    }
  }

  return problems;
}

function trackedFiles(root: string): string[] {
  const output = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' });
  return output.split('\0').filter(Boolean).map((file) => normalize(file));
}

function report(problems: string[]): void {
  if (problems.length === 0) {
    process.stdout.write('check:license: ok\n');
    return;
  }
  for (const problem of problems) {
    process.stderr.write(`${problem}\n`);
  }
  process.exitCode = 1;
}

const entrypoint = process.argv[1];
if (entrypoint && entrypoint.endsWith('check-license.ts')) {
  const root = process.cwd();
  report(checkLicense({ root, files: trackedFiles(root) }));
}