// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createStreamingNpmPtyRunner,
  extractChallenge,
  looksRedacted,
  type PtyProcess,
  type PtySpawner
} from '../../src/npm-pty-stream.js';
import type { NpmProcessOptions } from '../../src/npm-exec.js';

const AUTH = 'https://www.npmjs.com/auth/cli/7ef0adb4-1a2a-4cd8-b39c-19c5b056224d';
const DONE = 'https://registry.npmjs.org/-/v1/done?authId=8f0c2f4a-1b1b-4c3c-9d9d-0a1b2c3d4e5f';

const PROCESS_OPTIONS: NpmProcessOptions = {
  globalConfigAccess: 'none',
  configMutation: 'forbidden',
  manualOnly: true,
  brokerAutomation: { challengeInspection: true, providerSelection: true, authAutomation: false },
  launcher: { kind: 'real-pty', verified: true, note: 'streaming pty' },
  providerScope: {
    provider: 'none',
    challengeId: undefined,
    scopeToken: 'scope',
    disposed: false
  }
};

interface FakePty {
  readonly process: PtyProcess;
  emitData(chunk: string): void;
  emitExit(exitCode: number): void;
  killed: boolean;
  readonly argv: readonly string[];
}

function fakePty(argv: readonly string[]): FakePty {
  let dataListener: ((chunk: string) => void) | undefined;
  let exitListener: ((event: { exitCode: number | null }) => void) | undefined;
  const state = { killed: false };
  return {
    argv,
    get killed() { return state.killed; },
    process: {
      onData(listener) { dataListener = listener; },
      onExit(listener) { exitListener = listener; },
      kill() { state.killed = true; exitListener?.({ exitCode: null }); }
    },
    emitData(chunk) { dataListener?.(chunk); },
    emitExit(exitCode) { exitListener?.({ exitCode }); }
  };
}

test('extractChallenge returns the authUrl alone when npm never prints a doneUrl', () => {
  assert.equal(extractChallenge(''), undefined);
  // A truncated/partial authUrl is not complete yet.
  assert.equal(extractChallenge('Open this URL: https://www.npmjs.com/auth/cli/7ef0adb4'), undefined);
  const onlyAuth = extractChallenge(`Authenticate your account at:\n${AUTH}\n`);
  assert.deepEqual(onlyAuth, { authUrl: AUTH });
  // doneUrl is captured opportunistically when present, but never required.
  const pair = extractChallenge(`Open this URL: ${AUTH}\nthen ${DONE}`);
  assert.deepEqual(pair, { authUrl: AUTH, doneUrl: DONE });
});

test('extractChallenge tolerates ANSI noise around the URLs', () => {
  const noisy = `\u001b[1mAuthenticate your account at:\u001b[0m\n${AUTH}\n\u001b[32mdone\u001b[0m ${DONE}`;
  const pair = extractChallenge(noisy);
  assert.equal(pair?.authUrl, AUTH);
  assert.equal(pair?.doneUrl, DONE);
});

test('extractChallenge refuses a non-npm authUrl origin', () => {
  const hostile = 'https://evil.example/auth/cli/7ef0adb4-1a2a-4cd8-b39c-19c5b056224d';
  assert.equal(extractChallenge(`${hostile}\n${DONE}`), undefined);
});

test('looksRedacted detects the masked pipe output', () => {
  assert.equal(looksRedacted('error https://www.npmjs.com/auth/cli/***'), true);
  assert.equal(looksRedacted(`Open ${AUTH}`), false);
});

test('streaming runner hands the challenge to the handler while npm is still running', async () => {
  const pty = fakePty([]);
  const seen: string[] = [];
  const runner = createStreamingNpmPtyRunner({
    spawnPty: (() => pty.process) as PtySpawner,
    onChallenge: async (challenge) => { seen.push(challenge.authUrl); }
  });

  const pending = runner(['stage', 'approve', 'staged-id'], {}, PROCESS_OPTIONS);
  // npm prints only the authUrl; doneUrl is polled internally, never echoed.
  pty.emitData(`Authenticate your account at:\n${AUTH}\n`);
  // Handler must fire before exit: this is the whole point of the streaming seam.
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(seen, [AUTH]);

  pty.emitData(`approved and published successfully\n`);
  pty.emitExit(0);
  const result = await pending;
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout ?? '', /approved and published successfully/);
});

test('streaming runner invokes the handler once even when output repeats the URL', async () => {
  const pty = fakePty([]);
  let calls = 0;
  const runner = createStreamingNpmPtyRunner({
    spawnPty: (() => pty.process) as PtySpawner,
    onChallenge: async () => { calls += 1; }
  });

  const pending = runner(['stage', 'approve', 'id'], {}, PROCESS_OPTIONS);
  pty.emitData(`${AUTH}\n${DONE}\n`);
  pty.emitData(`${AUTH}\n`);
  await Promise.resolve();
  await Promise.resolve();
  pty.emitExit(0);
  await pending;
  assert.equal(calls, 1);
});

test('streaming runner stays silent when npm masked the URLs (no TTY)', async () => {
  const pty = fakePty([]);
  let calls = 0;
  const runner = createStreamingNpmPtyRunner({
    spawnPty: (() => pty.process) as PtySpawner,
    onChallenge: async () => { calls += 1; }
  });

  const pending = runner(['stage', 'approve', 'id'], {}, PROCESS_OPTIONS);
  pty.emitData('npm error Open this URL in your browser to authenticate:\n  https://www.npmjs.com/auth/cli/***\n');
  pty.emitExit(1);
  const result = await pending;
  assert.equal(calls, 0);
  assert.equal(result.exitCode, 1);
});

test('streaming runner reports a non-zero exit without inventing success', async () => {
  const pty = fakePty([]);
  const runner = createStreamingNpmPtyRunner({ spawnPty: (() => pty.process) as PtySpawner });
  const pending = runner(['stage', 'approve', 'id'], {}, PROCESS_OPTIONS);
  pty.emitExit(1);
  const result = await pending;
  assert.equal(result.exitCode, 1);
});

test('streaming runner reports a spawn failure instead of throwing', async () => {
  const runner = createStreamingNpmPtyRunner({
    spawnPty: (() => { throw new Error('conpty unavailable'); }) as PtySpawner
  });
  const result = await runner(['stage', 'approve', 'id'], {}, PROCESS_OPTIONS);
  assert.equal(result.exitCode, 127);
  assert.match(result.stderr ?? '', /conpty unavailable/);
});

test('streaming runner times out and kills the child', async () => {
  const pty = fakePty([]);
  const runner = createStreamingNpmPtyRunner({
    spawnPty: (() => pty.process) as PtySpawner,
    timeoutMs: 5
  });
  const pending = runner(['stage', 'approve', 'id'], {}, PROCESS_OPTIONS);
  pty.emitData('waiting for confirmation');
  const result = await pending;
  assert.equal(result.exitCode, 124);
  assert.equal(pty.killed, true);
});

test('streaming runner passes NO_COLOR, forwards the caller env, and uses the ConPTY DLL teardown', async () => {
  let capturedEnv: Record<string, string> | undefined;
  let capturedOpts: { useConptyDll?: boolean } | undefined;
  const pty = fakePty([]);
  const runner = createStreamingNpmPtyRunner({
    spawnPty: ((_file, _args, opts) => { capturedEnv = opts.env; capturedOpts = opts; return pty.process; }) as PtySpawner
  });
  const pending = runner(['stage', 'approve', 'id'], { NPM_CONFIG_USERCONFIG: 'x' }, PROCESS_OPTIONS);
  pty.emitExit(0);
  await pending;
  assert.equal(capturedEnv?.NO_COLOR, '1');
  assert.equal(capturedEnv?.NPM_CONFIG_USERCONFIG, 'x');
  // ConPTY DLL teardown avoids the AttachConsole helper crash on kill.
  assert.equal(capturedOpts?.useConptyDll, true);
});

test('with a challenge handler, npm is told not to block on its browser prompt via argv', async () => {
  let capturedArgs: readonly string[] | undefined;
  const pty = fakePty([]);
  const runner = createStreamingNpmPtyRunner({
    npmPath: 'C:/node/npm.exe',
    spawnPty: ((_file, args) => { capturedArgs = [...args]; return pty.process; }) as PtySpawner,
    onChallenge: async () => {}
  });
  const pending = runner(['stage', 'reject', 'id'], {}, PROCESS_OPTIONS);
  pty.emitExit(0);
  await pending;
  // argv form coerces to boolean false (env string "false" would still prompt).
  // Appended, never prepended: a leading global flag breaks commands that
  // declare a positional count (npm 11 `trust github` -> "Unknown positional
  // argument").
  assert.deepEqual(capturedArgs, ['stage', 'reject', 'id', '--browser=false']);
});

test('with a challenge handler, a positional-count command keeps its operands adjacent', async () => {
  let capturedArgs: readonly string[] | undefined;
  const pty = fakePty([]);
  const runner = createStreamingNpmPtyRunner({
    npmPath: 'C:/node/npm.exe',
    spawnPty: ((_file, args) => { capturedArgs = [...args]; return pty.process; }) as PtySpawner,
    onChallenge: async () => {}
  });
  // `npm trust github` declares static positionals = 1: anything ahead of the
  // package name is counted as an operand and rejected.
  const pending = runner(
    ['trust', 'github', 'pkg-name', '--file', 'wf.yml', '--repo', 'o/r', '--allow-stage-publish'],
    {},
    PROCESS_OPTIONS
  );
  pty.emitExit(0);
  await pending;
  assert.deepEqual(capturedArgs, [
    'trust',
    'github',
    'pkg-name',
    '--file',
    'wf.yml',
    '--repo',
    'o/r',
    '--allow-stage-publish',
    '--browser=false'
  ]);
  assert.notEqual(capturedArgs?.[0], '--browser=false');
});

test('without a challenge handler, npm args are passed through untouched', async () => {
  let capturedArgs: readonly string[] | undefined;
  const pty = fakePty([]);
  const runner = createStreamingNpmPtyRunner({
    npmPath: 'C:/node/npm.exe',
    spawnPty: ((_file, args) => { capturedArgs = [...args]; return pty.process; }) as PtySpawner
  });
  const pending = runner(['stage', 'view', 'id'], {}, PROCESS_OPTIONS);
  pty.emitExit(0);
  await pending;
  assert.deepEqual(capturedArgs, ['stage', 'view', 'id']);
});