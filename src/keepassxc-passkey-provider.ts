// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * KeePassXCPasskeyProvider — represents a real passkey entry in a KDBX file.
 *
 * KeePassXC 2.8.0 exposes passkeys through KeePassXC-Browser with
 * `Enable Passkeys` on. Signing happens in KeePassXC Desktop after a user
 * confirms the popup. There is NO official programmatic signing API, so this
 * provider deliberately exposes no `sign()` method. It only describes the
 * credential and delegates confirmation to an injected gate.
 *
 * Real-service acceptance requires a real KDBX passkey entry and a real
 * confirmation; both are user-authorized gates, not code-level results.
 */
import type { ChallengeEvidence } from './npm-challenge-observer.js';

export interface PasskeyDescriptor {
  /** KeePassXC-Browser entry title reference; never secret material. */
  readonly entryRef: string;
  /** Relying party the passkey is scoped to (e.g. www.npmjs.com). */
  readonly rpId: string;
}

export type ConfirmationOutcome = 'confirmed' | 'rejected' | 'timeout' | 'unavailable';

export interface ConfirmationResult {
  readonly outcome: ConfirmationOutcome;
  readonly evidence: ChallengeEvidence;
  readonly note: string;
}

export interface ConfirmationGate {
  request(descriptor: PasskeyDescriptor): Promise<ConfirmationResult>;
}

/** Fail-closed gate: never auto-confirms a passkey request. */
export function createManualConfirmationGate(): ConfirmationGate {
  return Object.freeze({
    request: async (): Promise<ConfirmationResult> => Object.freeze({
      outcome: 'unavailable' as const,
      evidence: 'contract-only' as const,
      note: 'real KeePassXC confirmation window is required; no automatic confirmation is available'
    })
  });
}

export class KeePassXCPasskeyProvider {
  /** Explicit capability disclosure — there is no headless signing method. */
  readonly signingCapability = 'browser-extension-only' as const;

  constructor(
    private readonly descriptor: PasskeyDescriptor,
    private readonly gate: ConfirmationGate = createManualConfirmationGate()
  ) {}

  describe(): Readonly<PasskeyDescriptor> {
    return Object.freeze({ ...this.descriptor });
  }

  async awaitConfirmation(): Promise<ConfirmationResult> {
    if (!this.descriptor.entryRef || !this.descriptor.rpId) {
      return Object.freeze({
        outcome: 'unavailable' as const,
        evidence: 'contract-only' as const,
        note: 'passkey descriptor is incomplete'
      });
    }
    try {
      return await this.gate.request(this.descriptor);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'unknown error';
      return Object.freeze({
        outcome: 'unavailable' as const,
        evidence: 'contract-only' as const,
        note: `confirmation gate failed: ${message}`
      });
    }
  }
}
