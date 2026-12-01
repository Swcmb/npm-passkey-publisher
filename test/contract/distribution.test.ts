// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Distribution contract: verifies the package.json bin/files/build wiring and
 * the committed CLI entry shebang so `npm pack` produces an installable,
 * runnable artifact. No network, no real publish.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../..', import.meta.url);
const ROOT_DIR = fileURLToPath(ROOT);

function readJson(rel: string): Record<string, unknown> {
  return JSON.parse(readFileSync(new URL(rel, ROOT), 'utf8')) as Record<string, unknown>;
}

test('package.json exposes a bin entry pointing at the built CLI', () => {
  const pkg = readJson('package.json');
  const bin = pkg['bin'];
  assert.ok(bin && typeof bin === 'object', 'bin must be an object');
  const entry = (bin as Record<string, string>)['npm-passkey-publisher'];
  assert.equal(entry, './dist/cli.js');
});

test('package.json files allowlist ships dist and docs but not src/test', () => {
  const pkg = readJson('package.json');
  const files = pkg['files'];
  assert.ok(Array.isArray(files), 'files must be an array');
  assert.ok((files as string[]).includes('dist/'));
  assert.ok((files as string[]).includes('README.md'));
  assert.ok((files as string[]).includes('LICENSE'));
  assert.ok(!(files as string[]).some((entry) => entry.startsWith('src')));
  assert.ok(!(files as string[]).some((entry) => entry.startsWith('test')));
});

test('build and prepack scripts are wired', () => {
  const pkg = readJson('package.json');
  const scripts = pkg['scripts'] as Record<string, string>;
  assert.equal(scripts['build'], 'tsc -p tsconfig.build.json');
  assert.equal(scripts['prepack'], 'npm run build');
});

test('tsconfig.build.json emits src to dist without tests', () => {
  const cfg = readJson('tsconfig.build.json') as {
    compilerOptions: Record<string, unknown>;
    include: string[];
    exclude: string[];
  };
  assert.equal(cfg.compilerOptions['rootDir'], 'src');
  assert.equal(cfg.compilerOptions['outDir'], 'dist');
  assert.equal(cfg.compilerOptions['noEmit'], false);
  assert.deepEqual(cfg.include, ['src/**/*.ts']);
  assert.ok(cfg.exclude.some((entry) => entry.startsWith('test')));
});

test('the CLI source begins with a node shebang and keeps the SPDX notice', () => {
  const src = readFileSync(join(ROOT_DIR, 'src', 'cli.ts'), 'utf8');
  assert.match(src, /^#!\/usr\/bin\/env node\r?\n/, 'cli.ts must start with a node shebang');
  assert.match(src, /SPDX-License-Identifier: GPL-3\.0-or-later/);
});

test('the CLI direct-entry guard matches compiled and source entrypoints', () => {
  const src = readFileSync(join(ROOT_DIR, 'src', 'cli.ts'), 'utf8');
  assert.match(src, /\/cli\\\.\(\?:ts\|js\)\$\//, 'direct-entry guard must accept cli.ts and cli.js');
});

test('the package is public only after the user authorized the 0.1.0 release', () => {
  const pkg = readJson('package.json');
  // Public release was explicitly authorized by the owner on 2026-12-01. Before
  // that authorization this module asserted `private === true`; the flag and
  // the version below are the evidence that the gate was opened deliberately
  // rather than by drift.
  assert.equal(pkg['private'], false, 'package must be public only with recorded user authorization');
  assert.equal(pkg['version'], '0.1.0', 'the first public release is 0.1.0');
});
