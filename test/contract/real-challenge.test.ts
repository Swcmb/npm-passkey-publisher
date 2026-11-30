// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import type { BrowserPort } from '../../src/browser-auth-adapter.js';
import type { NpmProcessResult } from '../../src/npm-exec.js';
import type { ObservedChallenge } from '../../src/npm-pty-stream.js';
import {
  challengeRunOptionsFromEnv,
  runRealChallenge,
  type ChallengeRunOptions
} from '../../src/real-challenge.js';

const AUTH = 'https://www.npmjs.com/auth/cli/7ef0adb4-1a2a-4cd8-b39c-19c5b056224d';
const DONE = 'https://registry.npmjs.org/-/v1/done?authId=8f0c2f4a-1b1b-4c3c-9d9d-0a1b2c3d4e5f';
const CHALLENGE: ObservedChallenge = Object.freeze({ authUrl: AUTH, doneUrl: DONE });

/** Records every dispatch; returns ok by default. */
function recordingPort(ok = true): { port: BrowserPort; urls: string[] } {
  const urls: string[] = [];
  const port: BrowserPort = {
    async dispatch(request) {
      urls.push(request.authUrl);
      return ok
        ? { ok: true as const, evidence: 'real-service' as const, note: 'opened system browser' }
        : { ok: false as const, reason: 'no system browser', evidence: 'contract-only' as const };
    }
  };
  return { port, urls };
}

function runnerWith(
  emit: (onChallenge: (c: ObservedChallenge) => Promise<void>) => Promise<void>,
  result: NpmProcessResult
): NonNullable<ChallengeRunOptions['runNpm']> {
  return async (_args, _cwd, onChallenge) => {
    await emit(onChallenge);
    return result;
  };
}

function baseOptions(overrides: Partial<ChallengeRunOptions>): ChallengeRunOptions {
  return { enabled: true, browser: 'edge', ...overrides };
}

test('gate closed: no process, NOT_ATTEMPTED', async () => {
  let called = false;
  const result = await runRealChallenge(['stage', 'reject', 'x'], baseOptions({
    enabled: false,
    runNpm: async () => { called = true; return { exitCode: 0, stdout: '' }; }
  }));
  assert.equal(result.state, 'NOT_ATTEMPTED');
  assert.equal(called, false);
  assert.deepEqual(result.argv, ['stage', 'reject', 'x']);
  assert.match(result.notes.join(' '), /real challenge gate is closed/);
});

test('no npm args: UNAVAILABLE', async () => {
  const result = await runRealChallenge([], baseOptions({}));
  assert.equal(result.state, 'UNAVAILABLE');
});

test('exit 0 with a dispatched challenge: COMPLETED', async () => {
  const rec = recordingPort(true);
  const result = await runRealChallenge(['stage', 'reject', 'id'], baseOptions({
    browserPort: rec.port,
    runNpm: runnerWith(async (onChallenge) => { await onChallenge(CHALLENGE); }, { exitCode: 0, stdout: 'approved and published successfully.\n' })
  }));
  assert.equal(result.state, 'COMPLETED');
  assert.equal(result.npmExitCode, 0);
  assert.equal(result.browserOk, true);
  assert.deepEqual(rec.urls, [AUTH]);
  assert.deepEqual(result.challenge, CHALLENGE);
});

test('exit 0 without any challenge: NO_CHALLENGE_REQUIRED (not FAILED)', async () => {
  const rec = recordingPort(true);
  const result = await runRealChallenge(['stage', 'view', 'id'], baseOptions({
    browserPort: rec.port,
    runNpm: runnerWith(async () => { /* never emits */ }, { exitCode: 0, stdout: 'id: abc\nstatus: staged\n' })
  }));
  assert.equal(result.state, 'NO_CHALLENGE_REQUIRED');
  assert.equal(result.npmExitCode, 0);
  assert.equal(result.challenge, undefined);
  assert.deepEqual(rec.urls, []);
  assert.match(result.notes.join(' '), /did not require one/);
});

test('non-zero exit without a challenge: FAILED', async () => {
  const result = await runRealChallenge(['stage', 'reject', 'id'], baseOptions({
    browserPort: recordingPort(true).port,
    runNpm: runnerWith(async () => { /* never emits */ }, { exitCode: 1, stderr: 'E404 not found\n' })
  }));
  assert.equal(result.state, 'FAILED');
  assert.match(result.notes.join(' '), /non-zero/);
});

test('non-zero exit after a dispatched challenge: BROWSER_DISPATCHED', async () => {
  const result = await runRealChallenge(['stage', 'reject', 'id'], baseOptions({
    browserPort: recordingPort(true).port,
    runNpm: runnerWith(async (onChallenge) => { await onChallenge(CHALLENGE); }, { exitCode: 1, stderr: 'user cancelled\n' })
  }));
  assert.equal(result.state, 'BROWSER_DISPATCHED');
  assert.equal(result.npmExitCode, 1);
});

test('masked authUrl (no TTY) is reported as FAILED with redacted=true', async () => {
  const result = await runRealChallenge(['stage', 'approve', 'id'], baseOptions({
    browserPort: recordingPort(true).port,
    runNpm: runnerWith(async () => { /* masked, no challenge */ }, { exitCode: 1, stdout: 'npm notice open https://www.npmjs.com/auth/cli/***\n' })
  }));
  assert.equal(result.state, 'FAILED');
  assert.equal(result.redacted, true);
});

test('challengeRunOptionsFromEnv parses opt-in, browser and timeout', () => {
  assert.deepEqual(challengeRunOptionsFromEnv({}), { enabled: false, browser: 'edge', timeoutMs: 180_000 });
  assert.equal(challengeRunOptionsFromEnv({ NPM_PASSKEY_REAL_CHALLENGE: '1' }).enabled, true);
  assert.equal(challengeRunOptionsFromEnv({ NPM_PASSKEY_REAL_CHALLENGE: 'true' }).enabled, false);
  assert.equal(challengeRunOptionsFromEnv({ NPM_PASSKEY_CHALLENGE_BROWSER: 'chrome' }).browser, 'chrome');
  assert.equal(challengeRunOptionsFromEnv({ NPM_PASSKEY_CHALLENGE_BROWSER: 'edge' }).browser, 'edge');
  assert.equal(challengeRunOptionsFromEnv({ NPM_PASSKEY_CHALLENGE_TIMEOUT_MS: '5000' }).timeoutMs, 5000);
  assert.equal(challengeRunOptionsFromEnv({ NPM_PASSKEY_CHALLENGE_TIMEOUT_MS: '-1' }).timeoutMs, 180_000);
  assert.equal(challengeRunOptionsFromEnv({ NPM_PASSKEY_CHALLENGE_TIMEOUT_MS: 'nope' }).timeoutMs, 180_000);
});
