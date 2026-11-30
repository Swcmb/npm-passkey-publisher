// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * BrowserAuthAdapter — dispatches an observed npm authUrl to a real browser.
 *
 * This module does not implement WebAuthn signing. It hands the WebAuthn
 * ceremony to KeePassXC-Browser running inside a system-installed Chrome/Edge.
 * The default port is fail-closed: no browser is launched unless a port is
 * explicitly injected. Bundled Chromium is never selected.
 */
import type { ChallengeEvidence } from './npm-challenge-observer.js';

export interface BrowserDispatchRequest {
  readonly authUrl: string;
  readonly expectedOrigin: string;
}

export type BrowserDispatchResult =
  | { readonly ok: true; readonly evidence: ChallengeEvidence; readonly note: string }
  | { readonly ok: false; readonly reason: string; readonly evidence: ChallengeEvidence };

export interface BrowserPort {
  dispatch(request: BrowserDispatchRequest): Promise<BrowserDispatchResult>;
}

/** Fail-closed default: no browser capability is assumed. */
export function createBlockedBrowserPort(): BrowserPort {
  return Object.freeze({
    dispatch: async (): Promise<BrowserDispatchResult> => Object.freeze({
      ok: false as const,
      reason: 'no browser port injected; browser dispatch is disabled',
      evidence: 'contract-only' as const
    })
  });
}

export class BrowserAuthAdapter {
  constructor(private readonly port: BrowserPort = createBlockedBrowserPort()) {}

  async dispatch(request: BrowserDispatchRequest): Promise<BrowserDispatchResult> {
    let parsed: URL;
    try {
      parsed = new URL(request.authUrl);
    } catch {
      return Object.freeze({
        ok: false as const,
        reason: 'invalid authUrl',
        evidence: 'contract-only' as const
      });
    }
    if (parsed.protocol !== 'https:') {
      return Object.freeze({
        ok: false as const,
        reason: 'non-https authUrl is rejected',
        evidence: 'contract-only' as const
      });
    }
    if (parsed.origin !== request.expectedOrigin) {
      return Object.freeze({
        ok: false as const,
        reason: 'authUrl origin does not match the observed challenge origin',
        evidence: 'contract-only' as const
      });
    }
    try {
      return await this.port.dispatch(request);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'unknown error';
      return Object.freeze({
        ok: false as const,
        reason: `browser dispatch failed: ${message}`,
        evidence: 'contract-only' as const
      });
    }
  }
}
