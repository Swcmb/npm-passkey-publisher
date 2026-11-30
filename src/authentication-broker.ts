// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * AuthenticationBroker — orchestrates the five-module passkey flow.
 *
 * IDLE -> CHALLENGE_OBSERVED -> BROWSER_DISPATCHED -> AWAITING_CONFIRMATION
 *      -> WEBOTP_RECEIVED -> COMPLETED
 * with REJECTED / TIMEOUT / ERROR as terminal states (no silent retry).
 *
 * The broker never fabricates a token, never signs a challenge, and never
 * claims real-service verification. A webOtp token must be supplied by an
 * injected receiver that actually observed npm's doneUrl response.
 */
import type { ChallengeEvidence } from './npm-challenge-observer.js';
import { NpmChallengeObserver, type ChallengeSnapshot } from './npm-challenge-observer.js';
import { BrowserAuthAdapter, type BrowserDispatchResult } from './browser-auth-adapter.js';
import { KeePassXCPasskeyProvider, type ConfirmationResult } from './keepassxc-passkey-provider.js';

export type BrokerState =
  | 'IDLE'
  | 'CHALLENGE_OBSERVED'
  | 'BROWSER_DISPATCHED'
  | 'AWAITING_CONFIRMATION'
  | 'WEBOTP_RECEIVED'
  | 'COMPLETED'
  | 'REJECTED'
  | 'TIMEOUT'
  | 'ERROR';

export interface WebOtpReceiver {
  /** Poll/read the doneUrl result. Must return undefined when not yet ready. */
  receive(authUrl: string, doneUrl: string): Promise<string | undefined>;
}

export interface BrokerDeps {
  readonly observer: NpmChallengeObserver;
  readonly browser: BrowserAuthAdapter;
  readonly provider: KeePassXCPasskeyProvider;
  readonly receiver: WebOtpReceiver;
}

export interface BrokerResult {
  readonly state: BrokerState;
  readonly evidence: ChallengeEvidence;
  readonly challenge?: ChallengeSnapshot;
  readonly browser?: BrowserDispatchResult;
  readonly confirmation?: ConfirmationResult;
  readonly tokenReceived: boolean;
  readonly note: string;
}

export class AuthenticationBroker {
  private state: BrokerState = 'IDLE';

  constructor(private readonly deps: BrokerDeps) {}

  currentState(): BrokerState {
    return this.state;
  }

  async run(): Promise<BrokerResult> {
    try {
      return await this.runFlow();
    } catch (error: unknown) {
      this.state = 'ERROR';
      const message = error instanceof Error ? error.message : 'unknown error';
      return this.finish(this.state, 'contract-only', {
        tokenReceived: false,
        note: `authentication flow error: ${message}`
      });
    }
  }

  private async runFlow(): Promise<BrokerResult> {
    const challenge = this.deps.observer.observe();
    if (challenge.status !== 'observed' || challenge.authUrl === undefined || challenge.doneUrl === undefined) {
      this.state = challenge.status === 'rejected' ? 'REJECTED' : 'ERROR';
      return this.finish(this.state, challenge.evidence, {
        challenge,
        tokenReceived: false,
        note: challenge.status === 'rejected'
          ? 'npm challenge failed validation; no browser or passkey action taken'
          : 'no npm challenge was observed; nothing to authenticate'
      });
    }

    this.state = 'CHALLENGE_OBSERVED';
    const browser = await this.deps.browser.dispatch({
      authUrl: challenge.authUrl,
      expectedOrigin: challenge.origin ?? ''
    });
    if (!browser.ok) {
      this.state = 'ERROR';
      return this.finish(this.state, challenge.evidence, {
        challenge,
        browser,
        tokenReceived: false,
        note: browser.reason
      });
    }

    this.state = 'AWAITING_CONFIRMATION';
    const confirmation = await this.deps.provider.awaitConfirmation();
    if (confirmation.outcome !== 'confirmed') {
      this.state = confirmation.outcome === 'timeout' ? 'TIMEOUT' : 'REJECTED';
      return this.finish(this.state, challenge.evidence, {
        challenge,
        browser,
        confirmation,
        tokenReceived: false,
        note: confirmation.note
      });
    }

    const token = await this.deps.receiver.receive(challenge.authUrl, challenge.doneUrl);
    if (token === undefined || token.length === 0) {
      this.state = 'TIMEOUT';
      return this.finish(this.state, challenge.evidence, {
        challenge,
        browser,
        confirmation,
        tokenReceived: false,
        note: 'no webOtp token was received; npm command was not resumed'
      });
    }

    this.state = 'COMPLETED';
    return this.finish(this.state, challenge.evidence, {
      challenge,
      browser,
      confirmation,
      tokenReceived: true,
      note: 'webOtp token received; npm CLI may resume with its own otp retry'
    });
  }

  private finish(
    state: BrokerState,
    evidence: ChallengeEvidence,
    rest: Omit<BrokerResult, 'state' | 'evidence'>
  ): BrokerResult {
    return Object.freeze({ state, evidence, ...rest });
  }
}
