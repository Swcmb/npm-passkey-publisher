// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Opt-in real npm process boundary that preserves the TTY semantics npm's
 * otplease() requires. It is never the default for `exec --`; callers inject
 * it explicitly. The public runner contract is synchronous, so the PTY event
 * loop runs inside a Worker and the main thread blocks in Atomics.wait until
 * the worker writes {status, exitCode, output} into a SharedArrayBuffer.
 *
 * This module performs NO provider selection, browser launch, Registry call,
 * or npm config mutation. All those remain PENDING for later tasks.
 */
import { Worker } from 'node:worker_threads';
import { EXIT_CODES } from './exit-codes.js';
import { containsSecret, redact } from './redact.js';
import type { NpmProcessOptions, NpmProcessResult, NpmProcessRunner } from './npm-exec.js';

const DEFAULT_TIMEOUT_MS = 30_000;
const SHARED_BYTES = 16 + 1024 * 1024; // 16-byte Int32 header + 1 MiB output
const META_STATUS = 0;
const META_EXIT = 1;
const META_LEN = 2;
const STATUS_PENDING = 0;
const STATUS_DONE = 1;
const STATUS_ERROR = 2;

const SECRET_FLAG_PATTERN = /^(?:password|password-file|passwd|pw|passphrase|secret|token|otp|credential|auth(?:|-type|-token)|api[-_]?key|bearer|cookie|userconfig|proxy|registry|cache|ca|cert|key|https-key|sso|scope)$/i;
const SECRET_ENV_NAME_PATTERN = /NPM_CONFIG|PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|OTP|CREDENTIAL|AUTH|API[-_]?KEY|BEARER|COOKIE|ASSERTION|PRIVATE[-_]?KEY/i;
const MINIMAL_ENV_KEYS = ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'USERPROFILE', 'HOME'] as const;

export interface PtyWorkerParams {
  readonly buffer: SharedArrayBuffer;
  readonly npmPath: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

export interface PtyWorkerHandle {
  terminate(): Promise<number>;
}

export type PtyWorkerFactory = (params: PtyWorkerParams) => PtyWorkerHandle;

export interface RealPtyRunnerOptions {
  /** Milliseconds before the child is killed. Default 30_000. */
  timeoutMs?: number;
  /** Worker factory, injectable for tests (fake worker). */
  workerFactory?: PtyWorkerFactory;
  /** npm CLI path override; else resolve from env/platform default. */
  npmPath?: string;
  /** Parent env source for the minimal-env fallback; defaults to process.env. */
  parentEnv?: Readonly<Record<string, string | undefined>>;
}

// ---- ANSI / OSC stripping (pure, exported for unit tests) -------------------

/** Strip CSI (ESC [ ... letter) and OSC (ESC ] ... BEL or ST) sequences. */
export function stripAnsiSequences(value: string): string {
  // OSC sequences: ESC ] ... (BEL | ESC \) — greedy within the terminator.
  // eslint-disable-next-line no-control-regex -- control chars ARE the ANSI/OSC sequences being stripped
  const withoutOsc = value.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '');
  // CSI sequences: ESC [ ... final byte in @-~.
  // eslint-disable-next-line no-control-regex -- control chars ARE the ANSI/OSC sequences being stripped
  return withoutOsc.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '');
}

// ---- npm path resolution (pure, exported for unit tests) --------------------

export interface ResolveNpmPathInput {
  override?: string;
  parentEnv?: Readonly<Record<string, string | undefined>>;
}

export function resolveNpmPath(input: ResolveNpmPathInput, platform: NodeJS.Platform = process.platform): string {
  if (input.override) return input.override;
  const fromEnv = input.parentEnv?.NPM_PASSKEY_NPM_PATH;
  if (typeof fromEnv === 'string' && fromEnv.length > 0) return fromEnv;
  return platform === 'win32' ? 'npm.cmd' : 'npm';
}

// ---- default worker factory -------------------------------------------------

/**
 * Worker source is eval'd so no extra file is shipped. node-pty is loaded with
 * a lazy dynamic import INSIDE the worker; a missing module becomes a STATUS_ERROR
 * result (fail-closed) rather than a load-time crash of this module.
 */
const WORKER_SOURCE = `
const { workerData } = require('node:worker_threads');
const meta = new Int32Array(workerData.buffer, 0, 4);
const out = new Uint8Array(workerData.buffer, 16, workerData.buffer.byteLength - 16);
const enc = new TextEncoder();
function fail(message) {
  const bytes = enc.encode(message);
  out.set(bytes.subarray(0, Math.min(bytes.length, out.length)));
  Atomics.store(meta, 1, 99);
  Atomics.store(meta, 2, bytes.length);
  Atomics.store(meta, 0, 2);
  Atomics.notify(meta, 0);
}
(async () => {
  try {
    const ptyMod = await import('node-pty');
    const pty = ptyMod.default && ptyMod.default.spawn ? ptyMod.default : ptyMod;
    let buf = '';
    let finished = false;
    const term = pty.spawn(workerData.npmPath, [...workerData.args], {
      name: 'xterm-color', cols: 80, rows: 24,
      cwd: workerData.cwd, env: { ...workerData.env },
      // Prefer the ConPTY DLL path: its teardown does not fork a console helper
      // that calls AttachConsole, which crashes on Windows when the handle is
      // torn down. Behaviour-neutral for a normal run.
      useConptyDll: true
    });
    // Belt-and-braces: the main thread also bounds the wait with the same
    // timeout, but a worker-local timer guarantees the PTY child is killed
    // even if the main thread cannot terminate this worker promptly.
    const killTimer = setTimeout(() => { try { term.kill(); } catch {} }, workerData.timeoutMs);
    term.onData((d) => { buf += d; });
    term.onExit(({ exitCode }) => {
      if (finished) return;
      finished = true;
      clearTimeout(killTimer);
      const bytes = enc.encode(buf);
      out.set(bytes.subarray(0, Math.min(bytes.length, out.length)));
      Atomics.store(meta, 1, typeof exitCode === 'number' ? exitCode : 1);
      Atomics.store(meta, 2, bytes.length);
      Atomics.store(meta, 0, 1);
      Atomics.notify(meta, 0);
      try { term.kill(); } catch {}
    });
  } catch (error) {
    fail('PTY WORKER ERROR: ' + (error && error.message ? error.message : String(error)));
  }
})();
`;

function defaultWorkerFactory(timeoutMs: number, parentEnv: Readonly<Record<string, string | undefined>>): PtyWorkerFactory {
  return (params) => {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: {
        buffer: params.buffer,
        npmPath: params.npmPath,
        args: [...params.args],
        env: { ...params.env },
        cwd: typeof parentEnv.TEMP === 'string' && parentEnv.TEMP.length > 0 ? parentEnv.TEMP : process.cwd(),
        timeoutMs
      }
    });
    // The main thread is blocked in Atomics.wait; worker 'error' must also
    // notify so the wait cannot hang. Worker keeps the handle alive via ref.
    worker.on('error', () => {
      const meta = new Int32Array(params.buffer, 0, 4);
      if (Atomics.load(meta, META_STATUS) === STATUS_PENDING) {
        Atomics.store(meta, META_EXIT, 99);
        Atomics.store(meta, META_LEN, 0);
        Atomics.store(meta, META_STATUS, STATUS_ERROR);
        Atomics.notify(meta, 0);
      }
    });
    return {
      terminate: () => worker.terminate()
    };
  };
}

// ---- safety checks (main thread, before any worker creation) ----------------

function rejectReason(args: readonly string[], env: Readonly<Record<string, string>>, options: NpmProcessOptions): string | undefined {
  if (options.globalConfigAccess !== 'none') return 'global npm config access is prohibited';
  if (options.configMutation !== 'forbidden') return 'npm config mutation is prohibited';
  if (options.brokerAutomation.challengeInspection
    || options.brokerAutomation.providerSelection
    || options.brokerAutomation.authAutomation) {
    return 'broker automation is prohibited at the process boundary';
  }
  // Accept the legacy unverified stub contract (programmatic/manual-only
  // callers) and the verified real-pty descriptor emitted by the Phase A
  // realExec opt-in. Any other launcher — including 'shell' — stays blocked.
  const launcherOk =
    (options.launcher.kind === 'pty-stub' && options.launcher.verified === false)
    || (options.launcher.kind === 'real-pty' && options.launcher.verified === true);
  if (!launcherOk) {
    return 'only the pty-stub contract or the verified real-pty launcher is accepted';
  }
  for (const arg of args) {
    const flag = arg.replace(/^-{1,2}/, '').split('=', 1)[0]?.toLowerCase() ?? '';
    if (SECRET_FLAG_PATTERN.test(flag) || containsSecret(arg)) return 'secret-bearing argv value=[REDACTED] is prohibited';
  }
  for (const [name, value] of Object.entries(env)) {
    if (SECRET_ENV_NAME_PATTERN.test(name) || containsSecret(value)) return 'secret-bearing environment value=[REDACTED] is prohibited';
  }
  return undefined;
}

function blockResult(reason: string): NpmProcessResult {
  return {
    stderr: `NPM PTY REJECTED: ${redact(reason)}`,
    exitCode: EXIT_CODES.policyBlock
  };
}

function operationalResult(reason: string): NpmProcessResult {
  return {
    stderr: `NPM PTY OPERATIONAL FAILURE: ${redact(reason)}`,
    exitCode: EXIT_CODES.operationalFailure
  };
}

// ---- public factory ---------------------------------------------------------

export function createRealNpmPtyRunner(options: RealPtyRunnerOptions = {}): NpmProcessRunner {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const parentEnv = options.parentEnv ?? process.env;
  const factory = options.workerFactory ?? defaultWorkerFactory(timeoutMs, parentEnv);
  const npmPath = options.npmPath;

  return (args, env, processOptions): NpmProcessResult => {
    const reason = rejectReason(args, env, processOptions);
    if (reason !== undefined) return blockResult(reason);

    // Populate env: caller allowlist + minimal parent fallback. Never empty —
    // an empty env block makes ConPTY fail with error code 87.
    const childEnv: Record<string, string> = {};
    for (const key of MINIMAL_ENV_KEYS) {
      const value = parentEnv[key];
      if (typeof value === 'string' && value.length > 0) childEnv[key] = value;
    }
    for (const [name, value] of Object.entries(env)) childEnv[name] = value;
    if (Object.keys(childEnv).length === 0) {
      return operationalResult('no usable child environment available');
    }

    const buffer = new SharedArrayBuffer(SHARED_BYTES);
    const meta = new Int32Array(buffer, 0, 4);
    const out = new Uint8Array(buffer, 16, buffer.byteLength - 16);
    const handle = factory({
      buffer,
      npmPath: resolveNpmPath({ override: npmPath, parentEnv }),
      args: [...args],
      env: childEnv
    });

    let waitResult: 'ok' | 'not-equal' | 'timed-out';
    try {
      waitResult = Atomics.wait(meta, META_STATUS, STATUS_PENDING, timeoutMs);
    } catch {
      void handle.terminate();
      return operationalResult('Atomics.wait is unavailable on this thread');
    }

    if (waitResult === 'timed-out') {
      void handle.terminate();
      return operationalResult(`PTY timed out after ${timeoutMs}ms`);
    }

    const status = Atomics.load(meta, META_STATUS);
    const exitCode = Atomics.load(meta, META_EXIT);
    const len = Atomics.load(meta, META_LEN);
    const bytes = out.subarray(0, Math.min(Math.max(len, 0), out.length));
    const raw = new TextDecoder().decode(bytes);

    if (status === STATUS_ERROR) {
      void handle.terminate();
      return operationalResult(raw || 'PTY worker failed');
    }
    if (status !== STATUS_DONE) {
      void handle.terminate();
      return operationalResult('PTY worker did not report completion');
    }

    const stdout = redact(stripAnsiSequences(raw));
    return { stdout, stderr: '', exitCode };
  };
}
