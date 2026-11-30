// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Contract tests for the five-module passkey authentication architecture.
 * No real npm challenge, browser, KeePassXC database or UIA action is used.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthenticationBroker, type BrokerDeps, type WebOtpReceiver } from '../../src/authentication-broker.js';
import {
  BrowserAuthAdapter,
  createBlockedBrowserPort,
  type BrowserDispatchResult
} from '../../src/browser-auth-adapter.js';
import {
  KeePassXCPasskeyProvider,
  createManualConfirmationGate,
  type ConfirmationResult
} from '../../src/keepassxc-passkey-provider.js';
import {
  NpmChallengeObserver,
  createEmptyChallengeSource,
  type ChallengeSource
} from '../../src/npm-challenge-observer.js';
import {
  WindowsUIAutomationAdapter,
  type UiaDriver
} from '../../src/windows-ui-automation-adapter.js';

const AUTH = 'https://www.npmjs.com/auth/webauthn?challenge=abc';
const DONE = 'https://registry.npmjs.org/-/npm/v1/otp/done?id=abc';
const ORIGIN = 'https://www.npmjs.com';

function source(challenge: { authUrl: string; doneUrl: string } | undefined, evidence: 'contract-only' | 'real-service' = 'contract-only'): ChallengeSource {
  return Object.freeze({ evidence, read: () => challenge });
}

function confirmed(): ConfirmationResult {
  return Object.freeze({ outcome: 'confirmed' as const, evidence: 'contract-only' as const, note: 'test confirmation' });
}

test('NpmChallengeObserver fails closed on absent and invalid challenges', () => {
  const absent = new NpmChallengeObserver(createEmptyChallengeSource()).observe();
  assert.equal(absent.status, 'absent');
  assert.equal(absent.evidence, 'contract-only');

  const bad = new NpmChallengeObserver(source({ authUrl: 'https://evil.test/auth', doneUrl: DONE })).observe();
  assert.equal(bad.status, 'rejected');
  assert.equal(bad.rejectReason, 'origin-not-allowed');

  const good = new NpmChallengeObserver(source({ authUrl: AUTH, doneUrl: DONE }, 'real-service'), () => '2026-11-30T00:00:00.000Z').observe();
  assert.equal(good.status, 'observed');
  assert.equal(good.evidence, 'real-service');
  assert.equal(good.authUrl, AUTH);
  assert.equal(good.origin, ORIGIN);
  assert.equal(good.observedAt, '2026-11-30T00:00:00.000Z');
});

test('BrowserAuthAdapter rejects invalid/origin-mismatched URLs and delegates valid ones', async () => {
  const blocked = new BrowserAuthAdapter();
  const noUrl = await blocked.dispatch({ authUrl: 'not-a-url', expectedOrigin: ORIGIN });
  assert.equal(noUrl.ok, false);
  assert.match(noUrl.reason, /invalid authUrl/);

  let delegated = 0;
  const adapter = new BrowserAuthAdapter({
    dispatch: async (): Promise<BrowserDispatchResult> => { delegated += 1; return Object.freeze({ ok: true as const, evidence: 'contract-only' as const, note: 'delegated' }); }
  });
  const mismatch = await adapter.dispatch({ authUrl: AUTH, expectedOrigin: 'https://evil.test' });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.reason, /origin does not match/);
  assert.equal(delegated, 0);

  const ok = await adapter.dispatch({ authUrl: AUTH, expectedOrigin: ORIGIN });
  assert.equal(ok.ok, true);
  assert.equal(delegated, 1);
  assert.equal(createBlockedBrowserPort !== undefined, true);
});

test('KeePassXCPasskeyProvider exposes no signing API and no secret material', async () => {
  const provider = new KeePassXCPasskeyProvider({ entryRef: 'npm-passkey', rpId: 'www.npmjs.com' });
  assert.equal(provider.signingCapability, 'browser-extension-only');
  assert.equal('sign' in provider, false, 'no programmatic signing method exists');
  assert.deepEqual(provider.describe(), { entryRef: 'npm-passkey', rpId: 'www.npmjs.com' });
  const result = await provider.awaitConfirmation();
  assert.equal(result.outcome, 'unavailable');
  assert.match(result.note, /real KeePassXC confirmation window is required/);

  const auto = new KeePassXCPasskeyProvider({ entryRef: 'npm-passkey', rpId: 'www.npmjs.com' }, { request: async () => confirmed() });
  assert.equal((await auto.awaitConfirmation()).outcome, 'confirmed');
  assert.equal(createManualConfirmationGate !== undefined, true);
});

test('WindowsUIAutomationAdapter is disabled by default and always discloses its nature', async () => {
  const disabled = new WindowsUIAutomationAdapter({ enabled: false, expectedRpId: 'www.npmjs.com' });
  const off = await disabled.confirm({ entryRef: 'npm-passkey', rpId: 'www.npmjs.com' });
  assert.equal(off.outcome, 'unavailable');
  assert.equal(off.experimental, true);
  assert.equal(off.weakensHumanConfirmation, true);
  assert.equal(off.notOfficialKeePassApi, true);
  assert.match(off.note, /explicit opt-in required/);

  const noDriver = new WindowsUIAutomationAdapter({ enabled: true, expectedRpId: 'www.npmjs.com' });
  assert.equal((await noDriver.confirm({ entryRef: 'npm-passkey', rpId: 'www.npmjs.com' })).outcome, 'unavailable');

  const driver: UiaDriver = { confirm: async () => confirmed() };
  const mismatch = new WindowsUIAutomationAdapter({ enabled: true, expectedRpId: 'www.npmjs.com' }, driver)
    .confirm({ entryRef: 'npm-passkey', rpId: 'evil.test' });
  assert.match((await mismatch).note, /RP ID does not match/);

  const ok = await new WindowsUIAutomationAdapter({ enabled: true, expectedRpId: 'www.npmjs.com' }, driver)
    .confirm({ entryRef: 'npm-passkey', rpId: 'www.npmjs.com' });
  assert.equal(ok.outcome, 'confirmed');
  assert.equal(ok.notOfficialKeePassApi, true);
});

function brokerDeps(overrides: Partial<BrokerDeps> = {}): BrokerDeps {
  const receiver: WebOtpReceiver = { receive: async () => 'webotp-token' };
  return {
    observer: new NpmChallengeObserver(source({ authUrl: AUTH, doneUrl: DONE })),
    browser: new BrowserAuthAdapter({ dispatch: async () => Object.freeze({ ok: true as const, evidence: 'contract-only' as const, note: 'ok' }) }),
    provider: new KeePassXCPasskeyProvider({ entryRef: 'npm-passkey', rpId: 'www.npmjs.com' }, { request: async () => confirmed() }),
    receiver,
    ...overrides
  };
}

test('AuthenticationBroker drives the full happy path without fabricating a signature', async () => {
  const broker = new AuthenticationBroker(brokerDeps());
  assert.equal(broker.currentState(), 'IDLE');
  const result = await broker.run();
  assert.equal(result.state, 'COMPLETED');
  assert.equal(result.tokenReceived, true);
  assert.equal(result.evidence, 'contract-only');
  assert.equal(broker.currentState(), 'COMPLETED');
  assert.match(result.note, /npm CLI may resume with its own otp retry/);
});

test('AuthenticationBroker stops at every terminal failure without retrying', async () => {
  const absent = await new AuthenticationBroker(brokerDeps({
    observer: new NpmChallengeObserver(createEmptyChallengeSource())
  })).run();
  assert.equal(absent.state, 'ERROR');
  assert.equal(absent.tokenReceived, false);

  const rejected = await new AuthenticationBroker(brokerDeps({
    observer: new NpmChallengeObserver(source({ authUrl: 'https://evil.test/a', doneUrl: DONE }))
  })).run();
  assert.equal(rejected.state, 'REJECTED');

  const browserFail = await new AuthenticationBroker(brokerDeps({ browser: new BrowserAuthAdapter() })).run();
  assert.equal(browserFail.state, 'ERROR');
  assert.match(browserFail.note, /no browser port injected/);

  const providerFail = await new AuthenticationBroker(brokerDeps({
    provider: new KeePassXCPasskeyProvider({ entryRef: 'npm-passkey', rpId: 'www.npmjs.com' })
  })).run();
  assert.equal(providerFail.state, 'REJECTED');

  const noToken = await new AuthenticationBroker(brokerDeps({
    receiver: { receive: async () => undefined }
  })).run();
  assert.equal(noToken.state, 'TIMEOUT');
  assert.equal(noToken.tokenReceived, false);
});

test('AuthenticationBroker maps injected dependency exceptions to terminal ERROR', async () => {
  const throwingBrowser = new BrowserAuthAdapter({
    dispatch: async (): Promise<BrowserDispatchResult> => { throw new Error('browser crashed'); }
  });
  const browserFail = await new AuthenticationBroker(brokerDeps({ browser: throwingBrowser })).run();
  assert.equal(browserFail.state, 'ERROR');
  assert.equal(browserFail.tokenReceived, false);
  assert.match(browserFail.note, /browser crashed/);

  const throwingReceiver: WebOtpReceiver = { receive: async () => { throw new Error('poll failed'); } };
  const receiverFail = await new AuthenticationBroker(brokerDeps({ receiver: throwingReceiver })).run();
  assert.equal(receiverFail.state, 'ERROR');
  assert.equal(receiverFail.tokenReceived, false);
  assert.match(receiverFail.note, /poll failed/);
});

test('Injected component exceptions become fail-closed results', async () => {
  const browser = new BrowserAuthAdapter({
    dispatch: async (): Promise<BrowserDispatchResult> => { throw new Error('boom'); }
  });
  const b = await browser.dispatch({ authUrl: AUTH, expectedOrigin: ORIGIN });
  assert.equal(b.ok, false);
  assert.match(b.reason, /browser dispatch failed/);

  const provider = new KeePassXCPasskeyProvider(
    { entryRef: 'npm-passkey', rpId: 'www.npmjs.com' },
    { request: async () => { throw new Error('gate down'); } }
  );
  const p = await provider.awaitConfirmation();
  assert.equal(p.outcome, 'unavailable');
  assert.match(p.note, /confirmation gate failed/);

  const driver: UiaDriver = { confirm: async () => { throw new Error('uia failed'); } };
  const u = await new WindowsUIAutomationAdapter({ enabled: true, expectedRpId: 'www.npmjs.com' }, driver)
    .confirm({ entryRef: 'npm-passkey', rpId: 'www.npmjs.com' });
  assert.equal(u.outcome, 'unavailable');
  assert.match(u.note, /UIA driver failed/);
});
