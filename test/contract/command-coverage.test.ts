// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { COMMANDS, NO_SIDE_EFFECTS, renderHelp, routeCommand } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import {
  findManagedNpmCommand,
  NPM_COMMAND_CATALOG,
  NPM_COMMAND_CATALOG_VERSION,
  validateNpmCommandCatalog,
  type NpmCommandFamily
} from '../../src/npm-exec.js';

/**
 * C-14 contract coverage. Every Prompt §9 command family is declared in both
 * the catalog and the CLI registry. Newly covered native npm shapes are
 * explicitly unsupported + exit 4 with no side effects. The catalog truth is
 * unchanged: only the original three read-only entries remain supported;
 * nothing is promoted without verified upstream evidence and contract tests.
 */

/** Prompt §9 family → representative registry command names that declare it. */
const FAMILY_COVERAGE: ReadonlyArray<{ family: NpmCommandFamily; commands: readonly string[] }> = [
  { family: 'metadata', commands: ['exec -- <npm args>'] },
  { family: 'identity', commands: ['auth list', 'auth test'] },
  { family: 'profile', commands: ['profile get', 'profile set'] },
  { family: 'two-factor', commands: ['2fa enable'] },
  { family: 'package', commands: ['package access', 'package owner', 'package deprecate', 'package dist-tag', 'package unpublish'] },
  { family: 'stage', commands: ['stage list', 'stage inspect', 'stage download', 'stage approve', 'stage reject'] },
  { family: 'trust', commands: ['trust apply <package>', 'trust list', 'trust verify <package>', 'trust revoke <package>'] },
  { family: 'tokens', commands: ['token list', 'token create', 'token revoke'] },
  { family: 'owners', commands: ['owner ls'] },
  { family: 'teams', commands: ['team create'] },
  { family: 'organizations', commands: ['org members ls'] },
  { family: 'registry-reads', commands: ['view dist-tags'] }
];

/** Native npm shapes newly declared in the CLI registry, all unsupported. */
const NEW_UNSUPPORTED: ReadonlyArray<readonly string[]> = [
  ['token', 'list'], ['token', 'create'], ['token', 'revoke'],
  ['package', 'access'], ['package', 'owner'], ['package', 'deprecate'],
  ['package', 'dist-tag'], ['package', 'unpublish'],
  ['profile', 'get'], ['profile', 'set'],
  ['2fa', 'enable'],
  ['owner', 'ls'], ['team', 'create'], ['org', 'members', 'ls'],
  ['view', 'dist-tags']
];

function escapeRegExp(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

test('C-14: every Prompt §9 family is declared in the catalog and the CLI registry', () => {
  const catalogFamilies = new Set(NPM_COMMAND_CATALOG.map((entry) => entry.family));
  const registryNames = new Set(COMMANDS.map((command) => command.name));
  for (const { family, commands } of FAMILY_COVERAGE) {
    assert.ok(catalogFamilies.has(family), `catalog missing family: ${family}`);
    for (const name of commands) {
      assert.ok(registryNames.has(name), `registry missing command for ${family}: ${name}`);
    }
  }
});

test('C-14: newly covered command shapes are unsupported and fail closed with exit 4', () => {
  for (const args of NEW_UNSUPPORTED) {
    const result = routeCommand(args, NO_SIDE_EFFECTS);
    assert.equal(result.exitCode, EXIT_CODES.userActionRequired, args.join(' '));
    assert.match(result.stdout, /UNSUPPORTED: .* is planned but not implemented/, args.join(' '));
    assert.equal(result.stderr, '', args.join(' '));
  }
});

test('C-14: help lists every newly covered shape as unsupported', () => {
  const help = renderHelp();
  for (const args of NEW_UNSUPPORTED) {
    const name = args.join(' ');
    assert.match(help, new RegExp(`^- ${escapeRegExp(name)} \\[unsupported\\]$`, 'm'), name);
  }
});

test('C-14: catalog truth is unchanged — three read-only supported entries, rest unsupported', () => {
  assert.equal(NPM_COMMAND_CATALOG_VERSION, 2);
  const supported = NPM_COMMAND_CATALOG.filter((entry) => entry.status === 'supported');
  assert.deepEqual(supported.map((entry) => entry.id), ['npm-version', 'npm-view-version', 'npm-whoami']);
  for (const entry of supported) {
    assert.equal(entry.riskClass, 'read-only');
    assert.equal(entry.contractTestStatus, 'contract-tested');
  }
  assert.equal(NPM_COMMAND_CATALOG.filter((entry) => entry.status === 'unsupported').length, 20);
  assert.deepEqual(validateNpmCommandCatalog(), []);
});

test('C-14: no newly covered shape resolves for managed npm execution', () => {
  for (const args of NEW_UNSUPPORTED) {
    assert.equal(findManagedNpmCommand(args), undefined, args.join(' '));
  }
});

test('C-14: destructive token/owner shapes stay explicitly unsupported in help and registry', () => {
  const help = renderHelp();
  for (const name of ['token create', 'token revoke', 'package unpublish', 'owner ls']) {
    const spec = COMMANDS.find((candidate) => candidate.name === name);
    assert.ok(spec, name);
    assert.equal(spec.status, 'unsupported', name);
    assert.match(help, new RegExp(`^- ${escapeRegExp(name)} \\[unsupported\\]$`, 'm'), name);
  }
});
