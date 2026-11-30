// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Real Playwright-backed headless browser factory (Task 9).
 *
 * Implements the injected `HeadlessBrowserFactory` boundary from
 * `webauthn-headless-poc.ts` with a system-installed Chrome or Edge browser and
 * the Playwright Credentials virtual authenticator. This project deliberately
 * does NOT use Playwright's bundled Chromium; the browser is selected via
 * `channel` (`'chrome'` or `'msedge'`, default `'msedge'`) or an explicit
 * `executablePath`. Playwright is imported dynamically so it stays out of the
 * default CLI startup path; importing this module never launches a browser.
 * A caller must explicitly create a factory and a session.
 *
 * Evidence boundary: a real browser and a real WebAuthn assertion can be
 * Integration-tested here. A real npm WebAuthn challenge and a real KeePassXC
 * passkey read remain PENDING/BLOCKED and are not claimed by this module.
 */
import type { Browser, BrowserContext, LaunchOptions, Page } from 'playwright';
import type {
  HeadlessBrowserFactory,
  HeadlessBrowserProfile,
  HeadlessBrowserSession,
  PlaywrightCredentialSeed
} from './webauthn-headless-poc.js';

export interface RealPlaywrightFactoryOptions {
  /** Navigation timeout in ms (default 30_000). */
  readonly navigationTimeoutMs?: number;
  /** System browser channel. Defaults to 'msedge'; bundled Chromium is not used. */
  readonly channel?: 'chrome' | 'msedge';
  /** Explicit browser executable path (overrides channel). */
  readonly executablePath?: string;
  /** Extra Chromium launch arguments (e.g. sandbox flags in CI). */
  readonly launchArgs?: readonly string[];
  /** Optional hook used by integration tests to observe/prepare the created page. */
  readonly onPage?: (page: Page) => void | Promise<void>;
  /** Optional hook called after navigation, before the session may be closed. */
  readonly afterNavigate?: (page: Page) => void | Promise<void>;
}

class RealPlaywrightSession implements HeadlessBrowserSession {
  private ready: Promise<void> | undefined;
  private browser: Browser | undefined;
  private context: BrowserContext | undefined;
  private page: Page | undefined;

  constructor(
    private readonly profile: HeadlessBrowserProfile,
    private readonly options: RealPlaywrightFactoryOptions
  ) {}

  private ensureReady(): Promise<void> {
    if (!this.ready) {
      this.ready = (async () => {
        const { chromium } = await import('playwright');
        const launchOptions: LaunchOptions = {
          headless: this.profile.headless,
          args: [...(this.options.launchArgs ?? [])],
          channel: this.options.channel ?? 'msedge',
          ...(this.options.executablePath ? { executablePath: this.options.executablePath } : {})
        };
        this.browser = await chromium.launch(launchOptions);
        this.context = await this.browser.newContext();
      })();
    }
    return this.ready;
  }

  async seedCredential(rpId: string, seed: PlaywrightCredentialSeed): Promise<void> {
    await this.ensureReady();
    if (!this.context) throw new Error('Playwright context unavailable');
    await this.context.credentials.create(rpId, {
      id: seed.id,
      privateKey: seed.privateKey,
      publicKey: seed.publicKey,
      userHandle: seed.userHandle,
      signCount: seed.signCount
    });
  }

  async installAuthenticator(): Promise<void> {
    await this.ensureReady();
    if (!this.context) throw new Error('Playwright context unavailable');
    await this.context.credentials.install();
  }

  async navigate(url: string): Promise<void> {
    await this.ensureReady();
    if (!this.context) throw new Error('Playwright context unavailable');
    this.page = await this.context.newPage();
    await this.options.onPage?.(this.page);
    await this.page.goto(url, { timeout: this.options.navigationTimeoutMs ?? 30_000 });
    await this.options.afterNavigate?.(this.page);
  }

  async close(): Promise<void> {
    const context = this.context;
    const browser = this.browser;
    this.page = undefined;
    this.context = undefined;
    this.browser = undefined;
    try {
      if (context) await context.close();
    } finally {
      // Always attempt to close the browser even if context.close() failed,
      // otherwise a failed context cleanup would leak the browser process.
      // A browser.close() error intentionally overrides the primary one.
      if (browser) await browser.close();
    }
  }

  /** Test/inspection hook; not part of the injected session contract. */
  getPage(): Page | undefined {
    return this.page;
  }
}

/**
 * Creates a real, explicit Playwright factory. No browser is launched until a
 * session method is called. The profile must be headless and isolated.
 */
export function createRealPlaywrightBrowserFactory(
  options: RealPlaywrightFactoryOptions = {}
): HeadlessBrowserFactory {
  return {
    create(profile: HeadlessBrowserProfile): HeadlessBrowserSession {
      if (profile.headless !== true || profile.isolated !== true) {
        throw new Error('Real Playwright factory requires a headless and isolated profile');
      }
      return new RealPlaywrightSession(profile, options);
    }
  };
}
