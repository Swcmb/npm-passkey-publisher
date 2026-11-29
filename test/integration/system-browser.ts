// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * System-browser detection helper for integration tests (P0 CI baseline).
 *
 * Detection is existence-based and side-effect free: it never launches a browser,
 * never downloads anything, and NEVER returns Playwright's bundled Chromium. Only
 * a system-installed Chrome or Edge channel is ever reported.
 *
 * Env switches (first match wins, fail closed):
 *   1. NPM_PASSKEY_SKIP_REAL_BROWSER=1        -> EXPLICIT_SKIP
 *   2. NPM_PASSKEY_REAL_BROWSER_CHANNEL=<bad> -> INVALID_CHANNEL_OVERRIDE
 *   3. NPM_PASSKEY_REAL_BROWSER_CHANNEL=<ok>  -> that channel, only if it exists
 *   4. no override                            -> auto-detect (msedge first, then chrome)
 *
 * Host independence: `platform` and `env` are injectable so unit tests do not
 * depend on the CI host OS or its environment variables (see SystemBrowserDeps).
 */
import { existsSync } from 'node:fs';

export type SystemBrowserChannel = 'msedge' | 'chrome';
export type BrowserSkipReason =
  | 'NO_SYSTEM_BROWSER'
  | 'EXPLICIT_SKIP'
  | 'INVALID_CHANNEL_OVERRIDE';

export interface SystemBrowserDetection {
  readonly channel: SystemBrowserChannel | undefined;
  readonly skipReason: BrowserSkipReason | undefined;
}

export interface SystemBrowserDeps {
  /** Override platform-specific install roots (used by hermetic tests). */
  readonly installRoots?: readonly string[];
  /** Injected existence check; defaults to existsSync. */
  readonly exists?: (candidatePath: string) => boolean;
  /** Injected platform so tests are host-independent; defaults to process.platform. */
  readonly platform?: NodeJS.Platform;
}

const EDGE = 'msedge';
const CHROME = 'chrome';
const VALID_CHANNELS: ReadonlySet<string> = Object.freeze(new Set([EDGE, CHROME]));

function result(
  channel: SystemBrowserChannel | undefined,
  skipReason: BrowserSkipReason | undefined
): SystemBrowserDetection {
  return { channel, skipReason };
}

/** Candidate executable file names per channel, ordered edge-first. */
function candidatesFor(
  channel: SystemBrowserChannel,
  platform: NodeJS.Platform
): readonly string[] {
  if (platform === 'win32') {
    return channel === EDGE
      ? ['msedge.exe', 'Microsoft/Edge/Application/msedge.exe']
      : ['chrome.exe', 'Google/Chrome/Application/chrome.exe'];
  }
  if (platform === 'darwin') {
    return channel === EDGE
      ? ['Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
      : ['Google Chrome.app/Contents/MacOS/Google Chrome'];
  }
  return channel === EDGE
    ? ['microsoft-edge', 'microsoft-edge-stable']
    : ['google-chrome', 'google-chrome-stable'];
}

function defaultInstallRoots(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): readonly string[] {
  if (platform === 'win32') {
    return [
      env['PROGRAMFILES'] ?? 'C:/Program Files',
      env['PROGRAMFILES(X86)'] ?? 'C:/Program Files (x86)',
      env['LOCALAPPDATA'] ?? 'C:/Users/AppData/Local'
    ];
  }
  if (platform === 'darwin') {
    return ['/Applications', '/usr/bin', '/usr/local/bin'];
  }
  return ['/usr/bin', '/usr/local/bin', '/opt'];
}

/**
 * Split PATH using the TARGET platform's delimiter, not the host's. With an
 * injected platform this stays host-independent even for multi-entry PATH values;
 * when platform is not injected it equals process.platform, so behaviour is
 * identical to node:path.delimiter on the real host.
 */
function pathDirectories(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): readonly string[] {
  const sep = platform === 'win32' ? ';' : ':';
  return (env.PATH ?? '').split(sep).filter(Boolean);
}

/**
 * Join a candidate path using the TARGET platform's separator, not the host's.
 * `path.join` would emit Windows backslashes even when `platform: 'darwin'|'linux'`
 * is injected, making host-independent tests impossible on a Windows runner.
 * When platform is not injected it equals process.platform, so real-host behaviour
 * is unchanged.
 */
function joinCandidate(dir: string, name: string, platform: NodeJS.Platform): string {
  const sep = platform === 'win32' ? '\\' : '/';
  const normalize = (value: string): string => value.replace(/[\\/]/g, sep);
  return `${normalize(dir)}${sep}${normalize(name)}`;
}

function channelExists(
  channel: SystemBrowserChannel,
  dirs: readonly string[],
  roots: readonly string[],
  exists: (p: string) => boolean,
  platform: NodeJS.Platform
): boolean {
  const names = candidatesFor(channel, platform);
  for (const dir of dirs) {
    for (const name of names) {
      if (exists(joinCandidate(dir, name, platform))) return true;
    }
  }
  for (const root of roots) {
    for (const name of names) {
      if (exists(joinCandidate(root, name, platform))) return true;
    }
  }
  return false;
}

/**
 * Detect a system-installed Chrome/Edge channel. Host-independent when `exists`,
 * `installRoots` and `platform` are injected. Never launches or downloads a browser.
 */
export function detectSystemBrowser(
  env: NodeJS.ProcessEnv = process.env,
  deps: SystemBrowserDeps = {}
): SystemBrowserDetection {
  // 1. Explicit opt-out always wins (fail closed, even with a channel override).
  if (env['NPM_PASSKEY_SKIP_REAL_BROWSER'] === '1') {
    return result(undefined, 'EXPLICIT_SKIP');
  }

  const platform = deps.platform ?? process.platform;
  const override = env['NPM_PASSKEY_REAL_BROWSER_CHANNEL'];
  const dirs = pathDirectories(env, platform);
  const roots = deps.installRoots ?? defaultInstallRoots(env, platform);
  const exists = deps.exists ?? existsSync;

  // 2. Invalid override -> reject without launching.
  if (override !== undefined && !VALID_CHANNELS.has(override)) {
    return result(undefined, 'INVALID_CHANNEL_OVERRIDE');
  }

  if (override !== undefined) {
    // 3. Valid override still verifies existence; absent -> fail closed.
    const channel = override as SystemBrowserChannel;
    return channelExists(channel, dirs, roots, exists, platform)
      ? result(channel, undefined)
      : result(undefined, 'NO_SYSTEM_BROWSER');
  }

  // 4. Auto-detect: msedge first, then chrome.
  if (channelExists(EDGE, dirs, roots, exists, platform)) return result(EDGE, undefined);
  if (channelExists(CHROME, dirs, roots, exists, platform)) return result(CHROME, undefined);
  return result(undefined, 'NO_SYSTEM_BROWSER');
}
