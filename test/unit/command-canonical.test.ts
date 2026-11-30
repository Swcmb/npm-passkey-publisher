// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { COMMANDS, CommandSpec, renderHelp, routeCommand } from '../../src/commands.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { runCli } from '../../src/cli.js';

const CANONICAL_NAMES = [
  'stage list',
  'stage inspect',
  'stage download',
  'stage approve',
  'stage reject',
  'trust apply <package>',
  'trust list',
  'trust verify <package>',
  'trust revoke <package>',
  'verify --batch <id>'
] as const;

const HIDDEN_ALIASES = ['inspect', 'approve', 'reject', 'list', 'revoke'] as const;

function commandNamed(name: string): CommandSpec {
  const command = COMMANDS.find((candidate) => candidate.name === name);
  assert.ok(command, `missing registry command: ${name}`);
  return command;
}

async function cli(args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const exitCode = await runCli(args, {
    writeStdout: (text) => stdout.push(text),
    writeStderr: (text) => stderr.push(text)
  });
  return { exitCode, stdout: stdout.join(''), stderr: stderr.join('') };
}

function helpBlock(name: string, status: string): string[] {
  const lines = renderHelp().split('\n');
  const heading = `- ${name} [${status}]`;
  const index = lines.indexOf(heading);
  assert.ok(index >= 0, `missing help heading: ${heading}`);
  return lines.slice(index, index + 4);
}

test('canonical command registry contains the HTML section 12 shapes', () => {
  const names = COMMANDS.map((command) => command.name);
  for (const name of CANONICAL_NAMES) {
    assert.ok(names.includes(name), `canonical command missing: ${name}`);
  }
  assert.ok(names.includes('status'));
  assert.ok(names.includes('status <runId>'));
  assert.ok(names.includes('verify <runId>'));
});

test('canonical planned commands fail closed with no side effects', () => {
  const canonicalPlanned: Array<[string, string[]]> = [
    ['token', ['token']],
    ['package', ['package']],
    ['profile', ['profile']]
  ];
  for (const [name, args] of canonicalPlanned) {
    const command = commandNamed(name);
    assert.notEqual(command.status, 'available', `${name} must not claim an implementation`);
    const result = routeCommand(args);
    assert.equal(result.exitCode, EXIT_CODES.userActionRequired, name);
    assert.match(result.stdout, new RegExp(`UNSUPPORTED: ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is (planned|unsupported) but not implemented`));
    assert.equal(result.stderr, '');
  }
});

test('workflow generate is an available canonical local generator', () => {
  const command = commandNamed('workflow generate');
  assert.equal(command.status, 'available');
  assert.deepEqual(command.pattern, ['workflow', 'generate']);
  assert.doesNotMatch(command.effects, /none in this task/i);
  assert.match(command.effects, /generated-template-only|no real OIDC publish/i);
  assert.match(renderHelp(), /^- workflow generate \[available\]$/m);
  const result = routeCommand(['workflow', 'generate']);
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.match(result.stderr, /USAGE ERROR/);
});

test('legacy bare-word aliases route to canonical commands but stay out of canonical help', () => {
  const aliases: Array<[string, string]> = [
    ['list', 'trust list'],
    ['revoke', 'trust revoke <package>']
  ];
  const help = renderHelp();
  for (const [alias, canonical] of aliases) {
    assert.ok(!COMMANDS.some((command) => command.name === alias && !command.hidden), `${alias} must be hidden`);
    assert.ok(!new RegExp(`^- ${alias} \\[`, 'm').test(help), `${alias} leaked into help`);
    assert.match(help, new RegExp(`^- ${canonical.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\[`, 'm'));
  }
});

test('trust lifecycle commands are available canonical shapes; hidden word aliases migrate too', () => {
  const shapes: Array<[string, string[]]> = [
    ['trust apply <package>', ['trust', 'apply', 'pkg']],
    ['trust list', ['trust', 'list']],
    ['trust verify <package>', ['trust', 'verify', 'pkg']],
    ['trust revoke <package>', ['trust', 'revoke', 'pkg']]
  ];
  for (const [name, args] of shapes) {
    const command = commandNamed(name);
    assert.equal(command.status, 'available', name);
    assert.doesNotMatch(command.effects, /none in this task/i, name);
    const result = routeCommand(args);
    assert.doesNotMatch(result.stdout, /UNSUPPORTED/, name);
  }
  for (const alias of ['list', 'revoke']) {
    const command = commandNamed(alias);
    assert.equal(command.status, 'available', alias);
    assert.equal(command.hidden, true, alias);
    assert.equal(command.canonicalName, `trust ${alias}`, alias);
    assert.doesNotMatch(renderHelp(), new RegExp(`^- ${alias} \\[`, 'm'), alias);
  }
});

test('stage lifecycle commands are available canonical shapes; hidden word aliases migrate too', () => {
  const shapes: Array<[string, string[]]> = [
    ['stage list', ['stage', 'list']],
    ['stage inspect', ['stage', 'inspect', 'stage-1']],
    ['stage approve', ['stage', 'approve', 'stage-1']],
    ['stage reject', ['stage', 'reject', 'stage-1']]
  ];
  for (const [name, args] of shapes) {
    const command = commandNamed(name);
    assert.equal(command.status, 'available', name);
    assert.notEqual(command.status, 'planned', name);
    assert.match(command.effects, /recording|no remote write/i, name);
    assert.doesNotMatch(command.effects, /none in this task/i, name);
    const result = routeCommand(args);
    assert.notEqual(result.exitCode, EXIT_CODES.userActionRequired, name);
    assert.doesNotMatch(result.stdout, /UNSUPPORTED/, name);
  }
  for (const alias of ['inspect', 'approve', 'reject']) {
    const command = commandNamed(alias);
    assert.equal(command.status, 'available', alias);
    assert.equal(command.hidden, true, alias);
    assert.equal(command.canonicalName, `stage ${alias}`, alias);
    assert.doesNotMatch(renderHelp(), new RegExp(`^- ${alias} \\[`, 'm'), alias);
  }
  assert.match(renderHelp(), /experimental-only-unsupported/);
});

test('help matrix exactly reflects visible registry entries including status inputs and effects', () => {
  const help = renderHelp();
  const visible = COMMANDS.filter((command) => command.hidden !== true);
  const renderedNames = [...help.matchAll(/^- (.+) \[(available|planned|unsupported)\]$/gm)]
    .map((match) => match[1]);
  assert.deepEqual(renderedNames, visible.map((command) => command.name));
  for (const command of visible) {
    assert.equal(helpBlock(command.name, command.status)[0], `- ${command.name} [${command.status}]`);
    const block = helpBlock(command.name, command.status);
    assert.equal(block[1], `  Inputs: ${command.inputs}`);
    assert.equal(block[2], `  Effects: ${command.effects}`);
    assert.equal(block[3], `  Confirmations: ${command.confirmations}`);
  }
  for (const alias of HIDDEN_ALIASES) {
    assert.ok(!renderedNames.includes(alias), `hidden alias ${alias} appeared in help`);
  }
});

test('canonical no-argument status is available and fails closed without a local state backend', async () => {
  const command = commandNamed('status');
  assert.equal(command.status, 'available');
  assert.match(command.effects, /read-only/i);
  assert.doesNotMatch(command.effects, /none in this task/i);
  const help = renderHelp();
  assert.match(help, /^- status \[available\]$/m);
  const result = routeCommand(['status']);
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /STATUS USAGE ERROR:/);
  const viaCli = await cli(['status']);
  assert.equal(viaCli.exitCode, EXIT_CODES.usageError);
  assert.equal(viaCli.stdout, '');
  assert.match(viaCli.stderr, /STATUS USAGE ERROR:/);
});

test('verify --batch is available while the legacy verify runId alias stays hidden', async () => {
  const batch = commandNamed('verify --batch <id>');
  const run = commandNamed('verify <runId>');
  assert.equal(batch.status, 'available');
  assert.match(batch.effects, /read-only/i);
  assert.doesNotMatch(batch.effects, /none in this task/i);
  assert.equal(run.status, 'available');
  assert.equal(run.hidden, true);
  assert.equal(run.canonicalName, 'verify --batch <id>');
  const help = renderHelp();
  assert.match(help, /^- verify --batch <id> \[available\]$/m);
  assert.doesNotMatch(help, /^- verify <runId> \[available\]$/m);
  const batchResult = routeCommand(['verify', '--batch', 'batch-1']);
  assert.equal(batchResult.exitCode, EXIT_CODES.usageError);
  assert.equal(batchResult.stdout, '');
  assert.match(batchResult.stderr, /VERIFY USAGE ERROR:/);
  const viaCli = await cli(['verify', '--batch', 'batch-1']);
  assert.equal(viaCli.exitCode, EXIT_CODES.usageError);
  assert.equal(viaCli.stdout, '');
  assert.match(viaCli.stderr, /VERIFY USAGE ERROR:/);
});

test('legacy verify runId shape stays routable but is hidden from canonical help', async () => {
  const help = renderHelp();
  assert.ok(!/^- verify <runId> \[available\]$/m.test(help));
  assert.match(help, /^- verify --batch <id> \[available\]$/m);
  const result = routeCommand(['verify', 'run-1']);
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.match(result.stderr, /VERIFY USAGE ERROR:/);
  const viaCli = await cli(['verify', 'run-1']);
  assert.equal(viaCli.exitCode, EXIT_CODES.usageError);
  assert.match(viaCli.stderr, /VERIFY USAGE ERROR:/);
});

test('legacy verify runId shape remains a usage-error guard when the id is missing', async () => {
  const result = routeCommand(['verify']);
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.match(result.stderr, /MISSING ARGUMENT/);
});

test('verify --batch without an id reports the canonical missing-argument usage error', async () => {
  const result = routeCommand(['verify', '--batch']);
  assert.equal(result.exitCode, EXIT_CODES.usageError);
  assert.match(result.stderr, /MISSING ARGUMENT: verify --batch <id>/);
  assert.equal(result.stdout, '');
  const viaCli = await cli(['verify', '--batch']);
  assert.equal(viaCli.exitCode, EXIT_CODES.usageError);
  assert.match(viaCli.stderr, /MISSING ARGUMENT: verify --batch <id>/);
  assert.equal(viaCli.stdout, '');
});

test('publish bootstrap/stage/direct are available canonical shapes with a package-dir argument', () => {
  for (const name of ['publish bootstrap', 'publish stage', 'publish direct']) {
    const command = commandNamed(name);
    assert.equal(command.status, 'available', name);
    assert.deepEqual(command.pattern, ['publish', name.split(' ')[1], '<dir>']);
    assert.match(command.effects, /recording|no remote write/i, name);
    assert.doesNotMatch(command.effects, /none in this task/i, name);
    assert.match(renderHelp(), new RegExp(`^- ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\[available\\]$`, 'm'));
  }
  const missing = routeCommand(['publish', 'bootstrap']);
  assert.equal(missing.exitCode, EXIT_CODES.usageError);
  assert.match(missing.stderr, /MISSING ARGUMENT: publish bootstrap/);
});
