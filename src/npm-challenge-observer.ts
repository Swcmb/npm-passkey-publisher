// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * NpmChallengeObserver — observes and validates a real npm Web OTP challenge.
 *
 * This module performs no browser launch, no passkey signing, and no Registry
 * call. It only wraps the existing fail-closed validators and attaches an
 * explicit evidence label. A 'real-service' label may only be supplied by a
 * source that actually observed an npm process challenge; all built-in
 * sources are 'contract-only'.
 */
import {
  observeWebOtpChallenge,
  type WebOtpChallenge
} from './webauthn-headless-poc.js';

export type ChallengeEvidence = 'contract-only' | 'real-service';

export interface ChallengeSource {
  readonly evidence: ChallengeEvidence;
  read(): WebOtpChallenge | undefined;
}

export type ChallengeStatus = 'observed' | 'rejected' | 'absent';

export interface ChallengeSnapshot {
  readonly status: ChallengeStatus;
  readonly evidence: ChallengeEvidence;
  readonly observedAt: string;
  readonly authUrl?: string;
  readonly doneUrl?: string;
  readonly origin?: string;
  readonly rejectReason?: string;
}

/** Built-in source: returns no challenge. Used for fail-closed defaults. */
export function createEmptyChallengeSource(): ChallengeSource {
  return Object.freeze({
    evidence: 'contract-only' as const,
    read: (): undefined => undefined
  });
}

export class NpmChallengeObserver {
  constructor(
    private readonly source: ChallengeSource = createEmptyChallengeSource(),
    private readonly clock: () => string = () => new Date().toISOString()
  ) {}

  observe(): ChallengeSnapshot {
    const observedAt = this.clock();
    const raw = this.source.read();
    if (raw === undefined) {
      return Object.freeze({ status: 'absent' as const, evidence: this.source.evidence, observedAt });
    }
    const validated = observeWebOtpChallenge(raw);
    if (!validated.ok) {
      return Object.freeze({
        status: 'rejected' as const,
        evidence: this.source.evidence,
        observedAt,
        rejectReason: validated.reason
      });
    }
    return Object.freeze({
      status: 'observed' as const,
      evidence: this.source.evidence,
      observedAt,
      authUrl: validated.authUrl,
      doneUrl: validated.doneUrl,
      origin: new URL(validated.authUrl).origin
    });
  }
}
