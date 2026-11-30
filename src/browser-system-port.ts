// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Real system-browser port for the passkey challenge.
 *
 * Only a system-installed Edge or Chrome is ever launched. Bundled Chromium
 * (the one Playwright ships) is deliberately never a candidate: the KeePassXC
 * browser extension must be paired with the browser that owns the WebAuthn
 * ceremony, and a throwaway Chromium profile has no such pairing.
 *
 * The URL handed in here is already validated by `BrowserAuthAdapter` (https,
 * and origin equal to the observed npm challenge origin) before dispatch, so
 * this module adds only one further rule of its own: it never accepts a URL
 * whose origin differs from the configured expected origin.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import type { BrowserDispatchRequest, BrowserDispatchResult, BrowserPort } from './browser-auth-adapter.js';

export type SystemBrowserKind = 'edge' | 'chrome';

export interface SystemBrowserPortOptions {
  /** Preferred browser. Default `edge`. */
  readonly browser?: SystemBrowserKind;
  /** Override the executable path (tests, or a non-standard install). */
  readonly executablePath?: string;
  /** Required origin of the dispatched URL. Default the npm web origin. */
  readonly expectedOrigin?: string;
  /** Launch detached without waiting; default true. */
  readonly detach?: boolean;
  /** Injected launcher for tests; must not open a real browser. */
  readonly launch?: (executable: string, url: string) => Promise<void>;
  /** Injected existence check for tests. */
  readonly exists?: (path: string) => boolean;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
}

const NPM_WEB_ORIGIN = 'https://www.npmjs.com';

/** Candidate executables, most specific first. Never a bundled Chromium. */
export function browserCandidates(
  kind: SystemBrowserKind,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv
): readonly string[] {
  const pathSep = platform === 'win32' ? ';' : ':';
  const pathDirs = (env.PATH ?? '').split(pathSep).filter(Boolean);
  // Join with the separator of the TARGET platform, not the host's. Using the
  // host `join` produced `C:\Program Files/Microsoft/Edge/...` when the win32
  // candidates were computed on a POSIX host (e.g. Linux CI), which broke the
  // win32 layout expectations and would mis-resolve a real Windows path if the
  // function ever ran cross-platform. Only win32 differs from POSIX here.
  const joinFor = (parts: string[]): string =>
    platform === 'win32' ? win32.join(...parts) : posix.join(...parts);

  if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]
      .filter((value): value is string => typeof value === 'string' && value.length > 0);
    const dirs = [...roots, ...pathDirs];
    return kind === 'edge'
      ? [
        ...dirs.map((dir) => joinFor([dir, 'Microsoft', 'Edge', 'Application', 'msedge.exe'])),
        ...dirs.map((dir) => joinFor([dir, 'msedge.exe']))
      ]
      : [
        ...dirs.map((dir) => joinFor([dir, 'Google', 'Chrome', 'Application', 'chrome.exe'])),
        ...dirs.map((dir) => joinFor([dir, 'chrome.exe']))
      ];
  }

  if (platform === 'darwin') {
    const dirs = ['/Applications', ...pathDirs];
    return kind === 'edge'
      ? dirs.map((dir) => joinFor([dir, 'Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge']))
      : dirs.map((dir) => joinFor([dir, 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome']));
  }

  const dirs = ['/usr/bin', '/usr/local/bin', '/opt', ...pathDirs];
  return kind === 'edge'
    ? [...dirs.map((dir) => joinFor([dir, 'microsoft-edge'])), ...dirs.map((dir) => joinFor([dir, 'microsoft-edge-stable']))]
    : [...dirs.map((dir) => joinFor([dir, 'google-chrome'])), ...dirs.map((dir) => joinFor([dir, 'google-chrome-stable']))];
}

/** Resolve the first existing candidate, or undefined. */
export function resolveBrowserExecutable(
  kind: SystemBrowserKind,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync
): string | undefined {
  return browserCandidates(kind, platform, env).find((candidate) => exists(candidate));
}

/**
 * Build a `BrowserPort` backed by a real system browser.
 *
 * Fails closed when no system browser is found: the passkey ceremony then never
 * starts, rather than silently falling back to a bundled Chromium.
 */
export function createSystemBrowserPort(options: SystemBrowserPortOptions = {}): BrowserPort {
  const kind = options.browser ?? 'edge';
  const expectedOrigin = options.expectedOrigin ?? NPM_WEB_ORIGIN;
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;
  const detach = options.detach ?? true;
  const launch = options.launch ?? defaultLaunch(detach);

  return Object.freeze({
    dispatch: async (request: BrowserDispatchRequest): Promise<BrowserDispatchResult> => {
      let parsed: URL;
      try {
        parsed = new URL(request.authUrl);
      } catch {
        return Object.freeze({ ok: false as const, reason: 'invalid authUrl', evidence: 'contract-only' as const });
      }
      if (parsed.origin !== expectedOrigin) {
        return Object.freeze({
          ok: false as const,
          reason: `authUrl origin ${parsed.origin} is not the expected ${expectedOrigin}`,
          evidence: 'contract-only' as const
        });
      }

      const executable = options.executablePath ?? resolveBrowserExecutable(kind, platform, env, exists);
      if (executable === undefined) {
        return Object.freeze({
          ok: false as const,
          reason: `no system ${kind} installation found; bundled Chromium is never used`,
          evidence: 'contract-only' as const
        });
      }

      try {
        await launch(executable, request.authUrl);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'unknown error';
        return Object.freeze({ ok: false as const, reason: `browser launch failed: ${message}`, evidence: 'contract-only' as const });
      }

      return Object.freeze({
        ok: true as const,
        evidence: 'real-service' as const,
        note: `dispatched authUrl to system ${kind} (${executable})`
      });
    }
  });
}

function defaultLaunch(detach: boolean): (executable: string, url: string) => Promise<void> {
  return async (executable, url) => {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(executable, [url], { detached: detach, stdio: 'ignore' });
      child.once('error', reject);
      if (detach) {
        child.unref();
        resolve();
        return;
      }
      child.once('exit', () => resolve());
    });
  };
}