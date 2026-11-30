// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Real npm 2FA challenge boundary for this tool's own CLI.
 *
 * This is the piece that was still missing: the passkey architecture had a
 * broker, an observer, a browser adapter and a provider, but nothing that fed
 * them a challenge from a real npm run. Here the streaming PTY runner and the
 * system-browser port are composed so the tool itself performs the ceremony.
 *
 * Hard boundaries, each deliberate:
 *  - Opt-in only. Without `NPM_PASSKEY_REAL_CHALLENGE=1` this returns the same
 *    fail-closed shape as before and starts no process.
 *  - npm keeps owning `doneUrl` polling. Nothing here reimplements it. npm
 *    never prints `doneUrl`; it only prints the `authUrl`, which is what we
 *    dispatch. npm then polls its own `doneUrl` in parallel and returns the
 *    token to its own CLI.
 *  - No assertion is fabricated and no token is captured. The tool observes a
 *    challenge, dispatches it, and reports npm's real exit code.
 *  - The authUrl must be exactly the npm web origin. A masked URL (`***`) is
 *    reported as a non-TTY failure rather than guessed at.
 */
import type { BrowserPort } from './browser-auth-adapter.js';
import { BrowserAuthAdapter } from './browser-auth-adapter.js';
import { createSystemBrowserPort, type SystemBrowserKind } from './browser-system-port.js';
import type { NpmProcessResult } from './npm-exec.js';
import {
  createStreamingNpmPtyRunner,
  looksRedacted,
  type ObservedChallenge
} from './npm-pty-stream.js';

export const REAL_CHALLENGE_ENV = 'NPM_PASSKEY_REAL_CHALLENGE';
export const CHALLENGE_BROWSER_ENV = 'NPM_PASSKEY_CHALLENGE_BROWSER';
export const CHALLENGE_TIMEOUT_ENV = 'NPM_PASSKEY_CHALLENGE_TIMEOUT_MS';

const NPM_WEB_ORIGIN = 'https://www.npmjs.com';
const DEFAULT_TIMEOUT_MS = 180_000;

export interface ChallengeRunOptions {
  readonly enabled: boolean;
  readonly browser?: SystemBrowserKind;
  readonly timeoutMs?: number;
  /** Injected for tests; defaults to the real system-browser port. */
  readonly browserPort?: BrowserPort;
  /** Injected for tests; replaces the streaming runner entirely. */
  readonly runNpm?: (args: readonly string[], cwd: string, onChallenge: (c: ObservedChallenge) => Promise<void>) => Promise<NpmProcessResult>;
}

export type ChallengeRunState =
  | 'NOT_ATTEMPTED'
  | 'CHALLENGE_OBSERVED'
  | 'BROWSER_DISPATCHED'
  | 'COMPLETED'
  /** npm exited 0 without ever emitting a challenge: the command did not need 2FA. */
  | 'NO_CHALLENGE_REQUIRED'
  | 'FAILED'
  | 'UNAVAILABLE';

export interface ChallengeRunResult {
  readonly state: ChallengeRunState;
  readonly argv: readonly string[];
  readonly challenge?: ObservedChallenge;
  readonly browserOk?: boolean;
  readonly browserNote?: string;
  readonly npmExitCode?: number;
  readonly redacted?: boolean;
  /** Redacted tail of npm's own output, kept only for failure diagnosis. */
  readonly outputTail?: string;
  readonly notes: readonly string[];
}

/** Read the opt-in flags. Absent or any other value keeps the gate closed. */
export function challengeRunOptionsFromEnv(env: NodeJS.ProcessEnv): { enabled: boolean; browser: SystemBrowserKind; timeoutMs: number } {
  const raw = env[CHALLENGE_TIMEOUT_ENV];
  const parsed = raw === undefined ? Number.NaN : Number(raw);
  const browser = env[CHALLENGE_BROWSER_ENV] === 'chrome' ? 'chrome' as const : 'edge' as const;
  return {
    enabled: env[REAL_CHALLENGE_ENV] === '1',
    browser,
    timeoutMs: Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_TIMEOUT_MS
  };
}

/**
 * Run one npm command under a real PTY, dispatching its 2FA challenge to a
 * system browser. Never returns `COMPLETED` unless npm itself exited 0.
 */
export async function runRealChallenge(
  args: readonly string[],
  options: ChallengeRunOptions
): Promise<ChallengeRunResult> {
  if (!options.enabled) {
    return Object.freeze({
      state: 'NOT_ATTEMPTED' as const,
      argv: Object.freeze([...args]),
      notes: Object.freeze([
        `real challenge gate is closed; set ${REAL_CHALLENGE_ENV}=1 to run a real npm 2FA ceremony`
      ])
    });
  }
  if (args.length === 0) {
    return Object.freeze({
      state: 'UNAVAILABLE' as const,
      argv: Object.freeze([]),
      notes: Object.freeze(['no npm arguments were supplied'])
    });
  }

  const notes: string[] = [];
  const browserPort = options.browserPort
    ?? createSystemBrowserPort({ browser: options.browser ?? 'edge', expectedOrigin: NPM_WEB_ORIGIN });
  const adapter = new BrowserAuthAdapter(browserPort);

  let observed: ObservedChallenge | undefined;
  let browserOk: boolean | undefined;
  let browserNote: string | undefined;
  let sawRedaction = false;

  const onChallenge = async (challenge: ObservedChallenge): Promise<void> => {
    observed = challenge;
    notes.push(`observed npm authUrl for ${new URL(challenge.authUrl).origin}`);
    const dispatch = await adapter.dispatch({
      authUrl: challenge.authUrl,
      expectedOrigin: NPM_WEB_ORIGIN
    });
    browserOk = dispatch.ok;
    browserNote = dispatch.ok ? dispatch.note : dispatch.reason;
    notes.push(dispatch.ok ? `browser dispatched: ${dispatch.note}` : `browser dispatch refused: ${dispatch.reason}`);
  };

  const runNpm = options.runNpm ?? defaultRunner(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, onChallenge);
  const result = await runNpm(args, process.cwd(), onChallenge);

  // The masked marker only appears when npm did not have a TTY, in which case
  // no challenge could ever be dispatched.
  if ((result.stdout ?? '').includes('auth/cli/***') || (result.stderr ?? '').includes('auth/cli/***')) {
    sawRedaction = true;
  }
  if (result.exitCode !== 0 && looksRedacted(`${result.stdout ?? ''}${result.stderr ?? ''}`)) {
    sawRedaction = true;
    notes.push('npm masked the authUrl (***): the child had no TTY, so no challenge could be dispatched');
  }

  let state: ChallengeRunState;
  if (sawRedaction) state = 'FAILED';
  else if (observed !== undefined && result.exitCode === 0) state = 'COMPLETED';
  else if (observed !== undefined) state = 'BROWSER_DISPATCHED';
  else if (result.exitCode === 0) state = 'NO_CHALLENGE_REQUIRED';
  else state = 'FAILED';

  if (observed === undefined && !sawRedaction) {
    notes.push(
      result.exitCode === 0
        ? 'npm exited 0 without emitting a 2FA challenge: this command did not require one'
        : 'npm exited non-zero without emitting a 2FA challenge'
    );
  }

  const combined = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim();
  const tail = combined.length === 0 ? undefined : combined.slice(-600);

  return Object.freeze({
    state,
    argv: Object.freeze([...args]),
    ...(observed === undefined ? {} : { challenge: observed }),
    ...(browserOk === undefined ? {} : { browserOk }),
    ...(browserNote === undefined ? {} : { browserNote }),
    ...(result.exitCode === undefined ? {} : { npmExitCode: result.exitCode }),
    ...(sawRedaction ? { redacted: true } : {}),
    ...(tail === undefined ? {} : { outputTail: tail }),
    notes: Object.freeze(notes)
  });
}

function defaultRunner(
  timeoutMs: number,
  onChallenge: (challenge: ObservedChallenge) => Promise<void>
): (args: readonly string[], cwd: string, handler: (c: ObservedChallenge) => Promise<void>) => Promise<NpmProcessResult> {
  void onChallenge;
  return async (args, cwd, handler) => {
    const runner = createStreamingNpmPtyRunner({ timeoutMs, onChallenge: handler, cwd });
    return await runner(args, {}, undefined);
  };
}