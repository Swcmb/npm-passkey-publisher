// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * WindowsUIAutomationAdapter — OPTIONAL EXPERIMENT.
 *
 * Automates the KeePassXC passkey confirmation window on Windows via UI
 * Automation. This is NOT a KeePassXC API and NOT headless signing. It clicks
 * the same confirmation a human would click, which WEAKENS the security
 * guarantee of human confirmation. It is off by default, requires an explicit
 * opt-in plus an injected UIA driver, and is subject to DB lock, OS
 * authentication and desktop-session limits.
 *
 * Never use this module's result as evidence of an official KeePass signing
 * capability. Real-service verification still requires a real npm challenge
 * and a real KeePassXC passkey.
 */
import type { ChallengeEvidence } from './npm-challenge-observer.js';
import type { PasskeyDescriptor } from './keepassxc-passkey-provider.js';
import type { ConfirmationResult } from './keepassxc-passkey-provider.js';

export interface UiaDriver {
  confirm(descriptor: PasskeyDescriptor): Promise<ConfirmationResult>;
}

export interface UiaPolicy {
  /** Explicit opt-in required; absent/false keeps the adapter disabled. */
  readonly enabled: boolean;
  /** Expected RP ID of the npm challenge; mismatch blocks the action. */
  readonly expectedRpId: string;
}

export interface UiaResult extends ConfirmationResult {
  readonly experimental: true;
  readonly weakensHumanConfirmation: true;
  readonly notOfficialKeePassApi: true;
}

function denied(note: string, evidence: ChallengeEvidence = 'contract-only'): UiaResult {
  return Object.freeze({
    outcome: 'unavailable' as const,
    evidence,
    note,
    experimental: true as const,
    weakensHumanConfirmation: true as const,
    notOfficialKeePassApi: true as const
  });
}

export class WindowsUIAutomationAdapter {
  readonly experimental = true as const;
  readonly weakensHumanConfirmation = true as const;
  readonly notOfficialKeePassApi = true as const;

  constructor(
    private readonly policy: UiaPolicy,
    private readonly driver?: UiaDriver
  ) {}

  async confirm(descriptor: PasskeyDescriptor): Promise<UiaResult> {
    if (this.policy.enabled !== true) {
      return denied('UI Automation adapter is disabled; explicit opt-in required');
    }
    if (this.driver === undefined) {
      return denied('no UIA driver injected; confirmation automation is unavailable');
    }
    if (descriptor.rpId !== this.policy.expectedRpId) {
      return denied('RP ID does not match the expected npm challenge; confirmation blocked');
    }
    let result: ConfirmationResult;
    try {
      result = await this.driver.confirm(descriptor);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'unknown error';
      return denied(`UIA driver failed: ${message}`);
    }
    return Object.freeze({
      ...result,
      experimental: true as const,
      weakensHumanConfirmation: true as const,
      notOfficialKeePassApi: true as const
    });
  }
}
