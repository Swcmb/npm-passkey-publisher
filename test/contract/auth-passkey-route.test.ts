// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Contract tests for the auth passkey CLI route. No real npm challenge,
 * browser, KeePassXC database or Registry call is used.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPasskeyAuthRouteContext,
  type PasskeyAuthEdgeDeps
} from '../../src/auth-passkey-edge.js';
import { runCli } from '../../src/cli.js';
import { COMMANDS, renderHelp } from '../../src/commands.js';
import type { BrowserDispatchResult, BrowserPort } from '../../src/browser-auth-adapter.js';
import type { ConfirmationGate } from '../../src/keepassxc-passkey-provider.js';
import type { ChallengeSource } from '../../src/npm-challenge-observer.js';

const AUTH = 'https://www.npmjs.com/auth/webauthn?challenge=abc';
const DONE = 'https://registry.npmjs.org/-/npm/v1/otp/done?id=abc';

function contractSource(): ChallengeSource {
  return Object.freeze({
    evidence: 'contract-only' as const,
    read: (): { authUrl: string; doneUrl: string } => ({ authUrl: AUTH, doneUrl: DONE })
  });
}

function okPort(): BrowserPort {
  return Object.freeze({
    dispatch: async (): Promise<BrowserDispatchResult> => Object.freeze({
      ok: true as const,
      evidence: 'contract-only' as const,
      note: 'stub browser dispatch'
    })
  });
}

function confirmedGate(): ConfirmationGate {
  return Object.freeze({
    request: async () => Object.freeze({
      outcome: 'confirmed' as const,
      evidence: 'contract-only' as const,
      note: 'stub confirmation'
    })
  });
}

test('auth passkey is registered and its help never claims real-service verification', () => {
  const command = COMMANDS.find((candidate) => candidate.name === 'auth passkey');
  assert.ok(command, 'auth passkey must be in the command registry');
  assert.equal(command.status, 'available');
  assert.match(command.effects, /no real npm challenge/);
  assert.match(command.effects, /token fabrication/);
  assert.match(renderHelp(), /auth passkey \[available\]/);
});

test('default CLI auth passkey run stays fail-closed at the user-action gate', async () => {
  let stdout = '';
  let stderr = '';
  const exitCode = await runCli(['auth', 'passkey'], {
    writeStdout: (text) => { stdout += text; },
    writeStderr: (text) => { stderr += text; }
  });
  assert.equal(exitCode, 4);
  assert.match(stdout, /state=ERROR/);
  assert.match(stdout, /evidence=contract-only/);
  assert.match(stdout, /tokenReceived=false/);
  assert.match(stdout, /realServiceGate=PENDING/);
  assert.match(stdout, /no npm challenge was observed/);
  assert.equal(stderr, '');
});

test('injected real-service deps reach COMPLETED without fabricating a signature', async () => {
  const deps: PasskeyAuthEdgeDeps = {
    source: { evidence: 'real-service', read: () => ({ authUrl: AUTH, doneUrl: DONE }) },
    browserPort: okPort(),
    confirmationGate: confirmedGate(),
    receiver: { receive: async () => 'webotp-token' },
    descriptor: { entryRef: 'npm-passkey', rpId: 'www.npmjs.com' }
  };
  const context = await createPasskeyAuthRouteContext(deps);
  assert.ok(context.passkeyAuthResult, 'a broker result must be precomputed');
  assert.equal(context.passkeyAuthResult.state, 'COMPLETED');
  assert.equal(context.passkeyAuthResult.evidence, 'real-service');
  assert.equal(context.passkeyAuthResult.tokenReceived, true);
});

test('edge converts an injected dependency exception into a terminal state', async () => {
  const context = await createPasskeyAuthRouteContext({
    source: contractSource(),
    browserPort: Object.freeze({
      dispatch: async (): Promise<BrowserDispatchResult> => { throw new Error('port crashed'); }
    })
  });
  assert.ok(context.passkeyAuthResult);
  assert.equal(context.passkeyAuthResult.state, 'ERROR');
  assert.equal(context.passkeyAuthResult.tokenReceived, false);
  assert.match(context.passkeyAuthResult.note, /port crashed/);
});
