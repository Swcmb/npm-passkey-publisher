// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Streaming PTY runner for real npm commands that raise a Web OTP challenge.
 *
 * The existing `createRealNpmPtyRunner()` has a synchronous contract: the main
 * thread blocks in `Atomics.wait` until the child exits. That is fine for
 * read-only commands, but it cannot work for a 2FA challenge, because npm
 * blocks until `doneUrl` yields a token, and that token only arrives after a
 * browser has been opened. A blocking runner would deadlock until timeout.
 *
 * This module is the async counterpart. It streams PTY output as it arrives and
 * exposes the challenge to a caller-supplied handler while npm is still
 * running. npm keeps owning `doneUrl` polling; nothing here reimplements it and
 * nothing here fabricates an assertion.
 *
 * Three hard rules, all verified against npm 11.19.1 source:
 *  1. `otplease()` only starts the web-OTP flow when stdin AND stdout are TTYs
 *     (lib/utils/auth.js). A pipe throws EOTP immediately.
 *  2. Only `authUrl` is printed; `webAuthOpener` polls `doneUrl` internally and
 *     never echoes it (npm-profile lib/index.js). Dispatch keys off `authUrl`.
 *  3. The `authUrl` is written with `redact: false`
 *     (lib/utils/open-url.js `outputMsg`), so a real TTY yields the full URL;
 *     a pipe yields `***`.
 */
import type { NpmProcessOptions, NpmProcessResult } from './npm-exec.js';
import { stripAnsiSequences } from './npm-pty-runner.js';

/** A challenge npm emitted on the terminal. */
export interface ObservedChallenge {
  readonly authUrl: string;
  /**
   * The doneUrl is optional because npm never prints it: `webAuthOpener` polls
   * it internally, in parallel with the opener, and only echoes `authUrl` to the
   * terminal. Dispatch therefore keys off `authUrl` alone; `doneUrl` is carried
   * only when a future npm version or an injected test surfaces it.
   */
  readonly doneUrl?: string;
}

export type ChallengeHandler = (challenge: ObservedChallenge) => Promise<void>;

export interface PtyProcess {
  onData(listener: (chunk: string) => void): void;
  onExit(listener: (event: { exitCode: number | null }) => void): void;
  kill(): void;
}

export type PtySpawner = (
  file: string,
  args: readonly string[],
  options: {
    name: string;
    cols: number;
    rows: number;
    cwd: string;
    env: Record<string, string>;
    /** Use the ConPTY DLL path, whose teardown does not fork an AttachConsole helper. */
    useConptyDll?: boolean;
  }
) => PtyProcess;

export interface StreamingPtyOptions {
  /** Hard upper bound; also the deadline for the human confirmation. */
  readonly timeoutMs?: number;
  /** Invoked once per successful challenge extraction, while npm is running. */
  readonly onChallenge?: ChallengeHandler;
  readonly npmPath?: string;
  readonly cwd?: string;
  /** Injected spawn for tests; defaults to the real node-pty module. */
  readonly spawnPty?: PtySpawner;
}

const DEFAULT_TIMEOUT_MS = 180_000;
const TIMEOUT_EXIT_CODE = 124;
const SPAWN_FAILURE_EXIT_CODE = 127;

/**
 * Environment keys a PTY child cannot work without. An empty env makes ConPTY
 * fail with error 87, and a missing PATH means npm.cmd cannot resolve its own
 * shim.
 */
const BASE_ENV_KEYS = [
  'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SystemDrive', 'windir',
  'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA',
  'COMSPEC', 'ComSpec', 'PROGRAMFILES', 'PROGRAMFILES(X86)'
] as const;

// Anchored to the npm web origin and a UUID path segment, so a hostile string
// echoed by a sub-process cannot redirect the browser elsewhere.
const AUTH_URL_PATTERN =
  /https:\/\/www\.npmjs\.com\/auth\/cli\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;
const DONE_URL_PATTERN =
  /https:\/\/registry\.npmjs\.org\/-\/v1\/done\?authId=[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;

/**
 * Extract the npm Web OTP `authUrl` from accumulated output.
 *
 * Only `authUrl` is required: npm's `webAuthOpener` polls `doneUrl` itself and
 * never writes it to the terminal. If a `doneUrl` does appear it is captured
 * opportunistically, but its absence never blocks dispatch. Returns undefined
 * while the authUrl is still incomplete so the caller keeps reading instead of
 * acting on half a URL.
 */
export function extractChallenge(output: string): ObservedChallenge | undefined {
  const clean = stripAnsiSequences(output);
  const auth = AUTH_URL_PATTERN.exec(clean);
  if (auth === null) return undefined;
  const done = DONE_URL_PATTERN.exec(clean);
  if (done === null) return Object.freeze({ authUrl: auth[0] });
  return Object.freeze({ authUrl: auth[0], doneUrl: done[0] });
}

/** True when npm masked the URLs, i.e. the child did not actually have a TTY. */
export function looksRedacted(output: string): boolean {
  return stripAnsiSequences(output).includes('https://www.npmjs.com/auth/cli/***');
}

/**
 * Build an async npm runner that streams a real PTY.
 *
 * Same argument shape as `NpmProcessRunner`, but it resolves instead of
 * blocking, so a challenge handler can be awaited before the child exits.
 */
export function createStreamingNpmPtyRunner(
  options: StreamingPtyOptions = {}
): (args: readonly string[], env: Readonly<Record<string, string>>, processOptions?: NpmProcessOptions) => Promise<NpmProcessResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return async (args, env): Promise<NpmProcessResult> => {
    const spawner = options.spawnPty ?? (await loadNodePty());
    if (spawner === undefined) {
      return { exitCode: SPAWN_FAILURE_EXIT_CODE, stderr: 'node-pty is unavailable' };
    }

    const requested = options.npmPath ?? (process.platform === 'win32' ? 'npm.cmd' : 'npm');
    // npm only skips its interactive "Press ENTER to open in the browser..."
    // prompt when `config.get('browser')` is the BOOLEAN false: `openUrlPrompt`
    // tests `browser === false` (lib/utils/open-url.js). The env form
    // `npm_config_browser=false` parses to the STRING "false" because `browser`
    // allows String types (verified via `npm config list --json`), which does
    // NOT match and still prompts. Only the argv form `--browser=false` coerces
    // to boolean false. So inject it as an argument when we are the ones opening
    // the browser: npm then returns immediately after printing the URL while
    // `webAuthOpener` still polls `doneUrl` in parallel and `otplease()` still
    // proceeds because stdin/stdout remain real TTYs.
    //
    // Position matters: appended AFTER the caller's args, never prepended. A
    // command that declares `static positionals = N` (npm 11 `trust github`
    // does, N=1) counts anything before its positional operands, so a leading
    // global flag makes npm reject the real package name with "Unknown
    // positional argument". Trailing placement parses identically for commands
    // without a positional count (`publish`, `stage publish`) and fixes it for
    // commands with one (`trust github|gitlab|revoke`).
    const effectiveArgs: readonly string[] = options.onChallenge === undefined
      ? args
      : [...args, '--browser=false'];
    // A PTY spawns the executable directly, not through a shell, so a bundle
    // like npm.cmd is not resolvable on its own. Wrap batch/shims in cmd.exe on
    // Windows; a real .exe or a POSIX binary is spawned as-is.
    const spawnTarget = process.platform === 'win32' && !/\.exe$/i.test(requested) && options.npmPath === undefined
      ? { file: process.env.COMSPEC ?? 'cmd.exe', args: ['/c', requested, ...effectiveArgs] }
      : { file: requested, args: [...effectiveArgs] };
    const cwd = options.cwd ?? process.cwd();
    // npm needs a usable PATH (it shells out for npm.cmd itself on Windows) and
    // the Windows system variables ConPTY requires. Caller env wins, so an
    // injected override is still honoured.
    const childEnv: Record<string, string> = { NO_COLOR: '1' };
    for (const key of BASE_ENV_KEYS) {
      const value = process.env[key];
      if (typeof value === 'string' && value.length > 0) childEnv[key] = value;
    }
    for (const [name, value] of Object.entries(env)) childEnv[name] = value;

    return await new Promise<NpmProcessResult>((resolve) => {
      let output = '';
      let handled = false;
      let settled = false;
      let timedOut = false;
      let child: PtyProcess | undefined;

      const finish = (exitCode: number | null): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        // A kill induced by the timeout may report exitCode null (or a normal
        // code) from the PTY; the timeout must still be what the caller sees.
        const effective = timedOut ? TIMEOUT_EXIT_CODE : exitCode;
        const snapshot = stripAnsiSequences(output);
        // A timeout kill still needs an explicit teardown (npm may be blocked
        // mid-ceremony). A clean exit does not: npm has already closed the PTY,
        // and a redundant kill on the ConPTY handle can leave the out-socket
        // handler dangling. The CLI additionally force-exits once the result is
        // rendered, so a lingering handle can never hang the process.
        if (timedOut) {
          try { child?.kill(); } catch { /* the child may already be gone */ }
        }
        resolve({ exitCode: effective ?? 1, stdout: snapshot });
      };

      const timer = setTimeout(() => {
        timedOut = true;
        // Do NOT kill here: finish() performs the single teardown kill when
        // timedOut is set. Killing in both places double-kills the ConPTY
        // handle, which crashes the parent (AttachConsole failed) on Windows.
        finish(TIMEOUT_EXIT_CODE);
      }, timeoutMs);

      try {
        child = spawner(spawnTarget.file, spawnTarget.args, {
          name: 'xterm-256color', cols: 200, rows: 50, cwd, env: childEnv,
          // Prefer the ConPTY DLL path: its teardown does not fork a console
          // helper that calls AttachConsole, which crashes the parent process
          // when it is force-killed. Behaviour-neutral for a normal run.
          useConptyDll: true
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        clearTimeout(timer);
        settled = true;
        resolve({ exitCode: SPAWN_FAILURE_EXIT_CODE, stderr: message });
        return;
      }

      child.onData((chunk) => {
        output += chunk;
        if (handled || options.onChallenge === undefined) return;
        const challenge = extractChallenge(output);
        if (challenge === undefined) return;
        handled = true;
        // A failing handler must not mask npm's own outcome: npm keeps waiting
        // for doneUrl, and the timeout still bounds the run.
        void options.onChallenge(challenge).catch(() => undefined);
      });

      child.onExit(({ exitCode }) => finish(exitCode));
    });
  };
}

async function loadNodePty(): Promise<PtySpawner | undefined> {
  try {
    const mod = await import('node-pty');
    const holder = mod as unknown as { default?: { spawn?: PtySpawner }; spawn?: PtySpawner };
    const spawnFn = holder.default?.spawn ?? holder.spawn;
    if (spawnFn === undefined) return undefined;
    const receiver = holder.default?.spawn !== undefined ? holder.default : mod;
    return (file, args, opts) => spawnFn.call(receiver, file, [...args], opts) as PtyProcess;
  } catch {
    return undefined;
  }
}