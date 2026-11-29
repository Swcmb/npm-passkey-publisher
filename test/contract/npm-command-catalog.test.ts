// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  NPM_COMMAND_CATALOG,
  NPM_COMMAND_CATALOG_VERSION,
  createActionConfirmation,
  findManagedNpmCommand,
  runNpmExec,
  validateNpmCommandCatalog,
  type NpmActionConfirmation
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

function concreteArgs(shape: readonly string[]): string[] {
  return shape.map((part) => {
    if (part === '<package>') return 'pkg';
    if (part === '<package>@<version>') return 'pkg@1.0.0';
    if (part === '<field>') return 'description';
    if (part === '<tag>') return 'latest';
    if (part === '<message>') return 'deprecated';
    if (part === '<value>') return 'description';
    if (part === '<stage-id>') return 'stage-123';
    if (part === '<team>') return 'publishers';
    if (part === '<org>') return 'npm-passkey';
    if (part === '<repository>') return 'owner-repo';
    if (part === '<workflow>') return 'publish-yml';
    if (part === '<f>') return 'oidc-template.json';
    if (part === '<r>') return 'owner/repo';
    if (part === '<trust-id>') return 'trust-1';
    return part;
  });
}

function assertManagedExecRejected(args: readonly string[], label: string): void {
  const runner = createStrictNpmProcessRunner({ stdout: 'ok\n' });
  const result = runNpmExec({
    mode: 'managed',
    args,
    env: { PATH: '/usr/bin' },
    npmProcessRunner: runner.run
  });

  assert.equal(result.ok, false, label);
  if (!result.ok) {
    assert.equal(result.exitCode, 3, label);
    assert.match(result.error, /NPM EXEC REJECTED/, label);
  }
  assert.deepEqual(runner.calls, [], label);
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
  for (const entry of NPM_COMMAND_CATALOG) {
    assert.match(
      entry.upstreamSourceRef,
      / \(npm 11\.19\.1 docs\) https:\/\/docs\.npmjs\.com\/cli\/v11\/commands\/[a-z0-9-]+$/,
      `bad upstreamSourceRef: ${entry.id}`
    );
  }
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
    assert.equal(findManagedNpmCommand(concreteArgs(shape))?.id, id);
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
    ['stage', 'view', '<stage-id>'],
    ['stage', 'approve', '<stage-id>'],
    ['stage', 'reject', '<stage-id>'],
    ['stage', 'download', '<stage-id>'],
    ['trust', 'github', '--file', '<f>', '--repository', '<r>', '--allow-stage-publish'],
    ['trust', 'github', '<package>', '--file', '<f>', '--repository', '<r>', '--allow-stage-publish'],
    ['trust', 'list'],
    ['trust', 'revoke', '<package>', '--id', '<trust-id>'],
    ['team', 'create', '<team>'],
    ['org', 'members', 'ls', '<org>'],
    ['token', 'list'],
    ['owner', 'ls', '<package>'],
    ['view', '<package>', 'dist-tags']
  ];

  const unsupportedIds = new Set<string>();
  for (const shape of unsupportedShapes) {
    const args = concreteArgs(shape);
    const entry = NPM_COMMAND_CATALOG.find((item) => item.shapes.some((candidate) => candidate.join(' ') === shape.join(' ')));
    assert.ok(entry, `missing declared command: ${shape.join(' ')}`);
    assert.equal(entry.status, 'unsupported', shape.join(' '));
    assert.equal(entry.contractTestStatus, 'not-applicable-unsupported', shape.join(' '));
    unsupportedIds.add(entry.id);
    assert.equal(findManagedNpmCommand(args), undefined, shape.join(' '));
    assertManagedExecRejected(args, shape.join(' '));
  }
  assert.equal(unsupportedIds.size, 20);
});

test('managed execution rejects every unsupported catalog entry before runner creation', () => {
  const unsupported = NPM_COMMAND_CATALOG.filter((entry) => entry.status === 'unsupported');
  assert.equal(unsupported.length, 20);
  for (const entry of unsupported) {
    const shape = entry.shapes[0];
    assert.ok(shape, entry.id);
    assertManagedExecRejected(concreteArgs(shape), entry.id);
  }
});

test('named unsupported boundaries remain blocked in managed mode', () => {
  assertManagedExecRejected(['publish'], 'npm-publish');
  assertManagedExecRejected(['trust', 'github', '--file', 'oidc-template.json', '--repository', 'owner/repo', '--allow-stage-publish'], 'npm-trust-apply');
  assertManagedExecRejected(['trust', 'revoke', 'pkg', '--id', 'trust-1'], 'npm-trust-revoke');
});

test('catalog makes no universal coverage claim', () => {
  const source = catalogSource();
  assert.ok(!/universal (?:npm )?command coverage/i.test(source));
  assert.ok(!/all npm commands/i.test(source));
  assert.match(source, /no universal-coverage claim/i);
});

test('stage inspect uses the real npm stage view shape', () => {
  const entry = NPM_COMMAND_CATALOG.find((item) => item.id === 'npm-stage-inspect');
  assert.deepEqual(entry?.shapes[0], ['stage', 'view', '<stage-id>']);
});

test('catalog contains no fabricated trust verify subcommand', () => {
  assert.equal(NPM_COMMAND_CATALOG.some((entry) => entry.shapes.some((shape) => shape[0] === 'trust' && shape[1] === 'verify')), false);
});

test('trust revoke requires an id argument', () => {
  const entry = NPM_COMMAND_CATALOG.find((item) => item.id === 'npm-trust-revoke');
  assert.ok(entry?.shapes[0]?.includes('--id'));
});

test('trust apply uses the real github shape with stage-only opt-in', () => {
  const entry = NPM_COMMAND_CATALOG.find((item) => item.id === 'npm-trust-apply');
  assert.deepEqual(entry?.shapes, [
    ['trust', 'github', '--file', '<f>', '--repository', '<r>', '--allow-stage-publish'],
    ['trust', 'github', '<package>', '--file', '<f>', '--repository', '<r>', '--allow-stage-publish']
  ]);
  assert.equal(entry?.shapes.some((shape) => shape.includes('--allow-publish')), false);
});

test('manual-only pass-through is a separate confirmed gate, not an auto-executing catalog entry', () => {
  const entryIds = new Set<string>(NPM_COMMAND_CATALOG.map((entry) => entry.id));
  assert.ok(!entryIds.has('manual-only'));
  assert.equal(NPM_COMMAND_CATALOG.find((entry) => entry.id === 'npm-publish')?.status, 'unsupported');

  const confirmation: NpmActionConfirmation = createActionConfirmation({
    action: 'publish',
    package: 'pkg',
    account: 'publisher',
    registry: 'https://registry.npmjs.org/',
    effect: 'publish package version to registry',
    destructiveness: 'destructive'
  });

  const managedRunner = createStrictNpmProcessRunner({ stdout: 'ok\n' });
  const managed = runNpmExec({
    mode: 'managed',
    args: ['publish', 'pkg@1.0.0'],
    env: { PATH: '/usr/bin' },
    npmProcessRunner: managedRunner.run
  });
  assert.equal(managed.ok, false);
  if (!managed.ok) assert.equal(managed.exitCode, 3);
  assert.deepEqual(managedRunner.calls, []);

  const manualRunner = createStrictNpmProcessRunner({ stdout: 'manual ok\n' });
  const manual = runNpmExec({
    mode: 'manual-only',
    args: ['publish', 'pkg@1.0.0'],
    env: { PATH: '/usr/bin' },
    confirmation,
    npmProcessRunner: manualRunner.run
  });
  assert.equal(manual.ok, true);
  if (manual.ok) assert.equal(manual.catalogEntryId, undefined);
  assert.equal(manualRunner.calls.length, 1);
  const call = manualRunner.calls[0];
  assert.ok(call);
  assert.equal(call.options.manualOnly, true);
  assert.deepEqual(call.options.brokerAutomation, {
    challengeInspection: false,
    providerSelection: false,
    authAutomation: false
  });
});
