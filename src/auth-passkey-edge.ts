// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * CLI edge for the five-module passkey authentication architecture.
 *
 * Builds and runs the AuthenticationBroker with fail-closed defaults: an empty
 * challenge source, a blocked browser port, an incomplete descriptor with a
 * manual-only confirmation gate, and a receiver that never yields a token.
 * No real npm challenge, browser launch, KeePassXC access, Registry call or
 * token fabrication occurs. Real adapters may be injected only by an explicit
 * caller (future Phase B/C integration), never selected by this edge itself.
 */
import {
  AuthenticationBroker,
  type BrokerDeps,
  type BrokerResult,
  type WebOtpReceiver
} from './authentication-broker.js';
import { BrowserAuthAdapter, type BrowserPort } from './browser-auth-adapter.js';
import {
  KeePassXCPasskeyProvider,
  type ConfirmationGate,
  type PasskeyDescriptor
} from './keepassxc-passkey-provider.js';
import {
  NpmChallengeObserver,
  createEmptyChallengeSource,
  type ChallengeSource
} from './npm-challenge-observer.js';

export interface PasskeyAuthEdgeDeps {
  readonly source?: ChallengeSource;
  readonly browserPort?: BrowserPort;
  readonly confirmationGate?: ConfirmationGate;
  readonly receiver?: WebOtpReceiver;
  readonly descriptor?: PasskeyDescriptor;
}

export interface PasskeyAuthEdgeContext {
  passkeyAuthResult?: BrokerResult;
  passkeyAuthInputsError?: string;
}

const EMPTY_DESCRIPTOR: PasskeyDescriptor = Object.freeze({ entryRef: '', rpId: '' });
const NO_RECEIVER: WebOtpReceiver = Object.freeze({ receive: async (): Promise<undefined> => undefined });

export async function createPasskeyAuthRouteContext(
  deps: PasskeyAuthEdgeDeps = {}
): Promise<PasskeyAuthEdgeContext> {
  try {
    const brokerDeps: BrokerDeps = {
      observer: new NpmChallengeObserver(deps.source ?? createEmptyChallengeSource()),
      browser: new BrowserAuthAdapter(deps.browserPort),
      provider: new KeePassXCPasskeyProvider(deps.descriptor ?? EMPTY_DESCRIPTOR, deps.confirmationGate),
      receiver: deps.receiver ?? NO_RECEIVER
    };
    const result = await new AuthenticationBroker(brokerDeps).run();
    return { passkeyAuthResult: result };
  } catch {
    return { passkeyAuthInputsError: 'passkey authentication inputs are unavailable' };
  }
}
