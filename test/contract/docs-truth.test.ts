// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { renderHelp } from '../../src/commands.js';
import { NPM_COMMAND_CATALOG } from '../../src/npm-exec.js';

/**
 * C-15 documentation truth. The public README command matrix must mirror the
 * generated CLI help (the single runtime truth) and the versioned npm catalog
 * table must keep the three-supported/partial-coverage truth. This catches
 * documentation drift where a command changed status in the registry but the
 * README still advertises the old planned/unsupported label.
 */

const README = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');

/** Parse `- <name> [<status>]` lines from generated help (visible commands only). */
function helpMatrix(): Map<string, string> {
  const result = new Map<string, string>();
  for (const line of renderHelp().split('\n')) {
    const match = line.match(/^- (.+) \[(available|planned|unsupported)\]$/);
    if (match) result.set(match[1] ?? '', match[2] ?? '');
  }
  return result;
}

/** Parse the CLI command table under the "### CLI commands" section of README. */
function readmeCliMatrix(): Map<string, string> {
  const section = README.split('### CLI commands')[1]?.split('\n### ')[0] ?? '';
  const result = new Map<string, string>();
  for (const line of section.split('\n')) {
    const match = line.match(/^\|\s*`([^`]+)`\s*\|\s*(available|planned|unsupported)\s*\|/);
    if (match) result.set(match[1] ?? '', match[2] ?? '');
  }
  return result;
}

test('C-15: README CLI command matrix mirrors generated help truth', () => {
  const help = helpMatrix();
  const readme = readmeCliMatrix();
  assert.ok(help.size > 0, 'help matrix must parse');
  for (const [name, status] of help) {
    assert.equal(readme.get(name), status, `README CLI matrix stale for ${name} (help=${status})`);
  }
  assert.equal(readme.size, help.size, 'README CLI matrix row count must equal visible help commands');
});

test('C-15: README catalog table keeps version-2 three-supported partial truth', () => {
  const section = README.split('### Managed npm execution catalog')[1]?.split('\n## ')[0] ?? '';
  const rows = section.split('\n').filter((line) => /^\|\s*`npm/.test(line));
  const supported = rows.filter((line) => line.includes('supported (contract-tested)'));
  const unsupported = rows.filter((line) => line.includes('| unsupported |'));
  assert.equal(supported.length, NPM_COMMAND_CATALOG.filter((entry) => entry.status === 'supported').length);
  assert.equal(unsupported.length, NPM_COMMAND_CATALOG.filter((entry) => entry.status === 'unsupported').length);
  assert.ok(!/universal|all npm commands/i.test(section), 'catalog section must not claim universal coverage');
});
