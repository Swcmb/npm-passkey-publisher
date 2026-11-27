// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  NPM_COMMAND_CATALOG,
  NPM_COMMAND_CATALOG_VERSION,
  findManagedNpmCommand,
  validateNpmCommandCatalog
} from '../../src/npm-exec.js';
import { createStrictNpmProcessRunner } from '../fakes/strict-npm-process-runner.js';

const REQUIRED_FAMILIES = [
  'metadata',
  'identity',
  'profile',
  'two-factor',
  'package',
  'stage',
  'trust',
  'tokens',
  'owners',
  'teams',
  'organizations',
  'registry-reads'
] as const;

const REQUIRED_STATUS_VALUES = ['supported', 'unsupported'] as const;

function catalogSource(): string {
  return readFileSync(new URL('../../src/npm-exec.ts', import.meta.url), 'utf8');
}

test('versioned catalog declares every required npm command family', () => {
  assert.equal(NPM_COMMAND_CATALOG_VERSION, 2);
  const families = new Set<string>(NPM_COMMAND_CATALOG.map((entry) => entry.family));
  for (const family of REQUIRED_FAMILIES) {
    assert.ok(families.has(family), `missing family: ${family}`);
  }
});

test('every catalog entry carries valid required metadata and a versioned source reference', () => {
  const ids = new Set<string>();
  const problems: string[] = [];

  for (const entry of NPM_COMMAND_CATALOG) {
    if (ids.has(entry.id)) problems.push(`duplicate id: ${entry.id}`);
    ids.add(entry.id);

    if (!entry.id || !(REQUIRED_FAMILIES as readonly string[]).includes(entry.family)) {
      problems.push(`bad identity: ${entry.id}`);
    }
    if (!(REQUIRED_STATUS_VALUES as readonly string[]).includes(entry.status)) {
      problems.push(`bad status: ${entry.id}`);
    }
    if (!Array.isArray(entry.shapes) || entry.shapes.length === 0) {
      problems.push(`missing shapes: ${entry.id}`);
    } else {
      for (const shape of entry.shapes) {
        if (!Array.isArray(shape) || shape.length === 0 || shape.some((part) => typeof part !== 'string' || part.length === 0)) {
          problems.push(`bad shape: ${entry.id}`);
        }
      }
    }
    if (!['none', 'native-session', 'native-oidc', 'user'].includes(entry.auth)) {
      problems.push(`bad auth: ${entry.id}`);
    }
    if (!['read-only', 'state-changing', 'destructive'].includes(entry.riskClass)) {
      problems.push(`bad riskClass: ${entry.id}`);
    }
    if (typeof entry.batchable !== 'boolean' || typeof entry.oidcEligible !== 'boolean') {
      problems.push(`bad batch/oidc flags: ${entry.id}`);
    }
    if (!/^npm CLI .+\(npm \d+\.\d+\.\d+ docs\)$/.test(entry.upstreamSourceRef)) {
      problems.push(`bad upstreamSourceRef: ${entry.id}`);
    }
    if (!['contract-tested', 'not-applicable-unsupported'].includes(entry.contractTestStatus)) {
      problems.push(`bad contractTestStatus: ${entry.id}`);
    }
    if (entry.status === 'supported' && entry.contractTestStatus !== 'contract-tested') {
      problems.push(`supported entry lacks contract test: ${entry.id}`);
    }
    if (entry.status === 'unsupported' && entry.contractTestStatus !== 'not-applicable-unsupported') {
      problems.push(`unsupported entry claims a contract test: ${entry.id}`);
    }
  }

  assert.deepEqual(problems, []);
  assert.deepEqual(validateNpmCommandCatalog(), []);
  assert.deepEqual(validateNpmCommandCatalog(NPM_COMMAND_CATALOG), []);
});

test('catalog exposes the original three supported read-only entries', () => {
  const originals: Array<[string, readonly string[]]> = [
    ['npm-version', ['--version']],
    ['npm-view-version', ['view', '<package>', 'version']],
    ['npm-whoami', ['whoami']]
  ];
  for (const [id, shape] of originals) {
    const entry = NPM_COMMAND_CATALOG.find((item) => item.id === id);
    assert.ok(entry, `missing original entry: ${id}`);
    assert.equal(entry.status, 'supported');
    assert.equal(entry.riskClass, 'read-only');
    assert.equal(entry.contractTestStatus, 'contract-tested');
    assert.ok(entry.shapes.some((candidate) => candidate.join(' ') === shape.join(' ')));
    assert.equal(findManagedNpmCommand(shape.map((part) => part === '<package>' ? 'pkg' : part))?.id, id);
  }
});

test('unimplemented command families are declared and cannot resolve for managed execution', () => {
  const unsupportedShapes: ReadonlyArray<readonly string[]> = [
    ['profile', 'set', '<field>', '<value>'],
    ['2fa', 'enable'],
    ['publish'],
    ['unpublish', '<package>'],
    ['deprecate', '<package>@<version>', '<message>'],
    ['dist-tag', 'add', '<package>@<version>', '<tag>'],
    ['access', 'set', 'public', '<package>'],
    ['stage', 'list'],
    ['stage', 'inspect', '<stage-id>'],
    ['stage', 'approve', '<stage-id>'],
    ['stage', 'reject', '<stage-id>'],
    ['stage', 'download', '<stage-id>'],
    ['team', 'create', '<team>'],
    ['org', 'members', 'ls', '<org>'],
    ['token', 'list'],
    ['owner', 'ls', '<package>'],
    ['view', '<package>', 'dist-tags']
  ];

  const unsupportedIds = new Set<string>();
  for (const shape of unsupportedShapes) {
    const entry = NPM_COMMAND_CATALOG.find((item) => item.shapes.some((candidate) => candidate.join(' ') === shape.join(' ')));
    assert.ok(entry, `missing declared command: ${shape.join(' ')}`);
    assert.equal(entry.status, 'unsupported', shape.join(' '));
    assert.equal(entry.contractTestStatus, 'not-applicable-unsupported', shape.join(' '));
    unsupportedIds.add(entry.id);
    assert.equal(findManagedNpmCommand(shape), undefined, shape.join(' '));
  }
  assert.ok(unsupportedIds.size >= 17);
});

test('managed execution resolves only supported catalog entries', () => {
  const runner = createStrictNpmProcessRunner({ stdout: 'ok\n' });
  const unsupported = NPM_COMMAND_CATALOG.filter((entry) => entry.status === 'unsupported');
  assert.ok(unsupported.length > 0);

  for (const entry of unsupported) {
    const shape = entry.shapes[0];
    assert.ok(shape);
    const args = shape.map((part) => part.startsWith('<') && part.endsWith('>') ? 'pkg' : part);
    assert.equal(findManagedNpmCommand(args), undefined, entry.id);
  }
  assert.deepEqual(runner.calls, []);
});

test('catalog makes no universal coverage claim', () => {
  const source = catalogSource();
  assert.ok(!/universal (?:npm )?command coverage/i.test(source));
  assert.ok(!/all npm commands/i.test(source));
  assert.match(source, /no universal-coverage claim/i);
});

test('manual-only pass-through remains a separate gate, not an auto-executing catalog entry', () => {
  const entryIds = new Set<string>(NPM_COMMAND_CATALOG.map((entry) => entry.id));
  assert.ok(!entryIds.has('manual-only'));
  assert.equal(NPM_COMMAND_CATALOG.find((entry) => entry.id === 'npm-publish')?.status, 'unsupported');

  const runner = createStrictNpmProcessRunner({ stdout: 'ok\n' });
  assert.equal(findManagedNpmCommand(['publish', 'pkg@1.0.0']), undefined);
  assert.deepEqual(runner.calls, []);
});
