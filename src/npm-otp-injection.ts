// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * npm OTP injection bridge — a standalone, injected process boundary that
 * launches npm in a PTY, detects npm's one-time-password prompt, asks the
 * injected Authentication Broker source for a real RFC 6238 code, and writes
 * that code to PTY stdin so npm's own otplease() performs validation.
 *
 * The tool does NOT bypass 2FA: npm still polls, retries and validates. This
 * module never selects a provider, launches a browser, calls the Registry, or
 * mutates npm config. It is not reachable from the public `runNpmExec` path.
 *
 * A live npm 2FA ceremony is PENDING: npm's exact prompt text and term.write()
 * are contract-only assumptions here, verified via an injected fake worker.
 */
import { Worker } from 'node:worker_threads';
import { EXIT_CODES } from './exit-codes.js';
import { containsSecret, redact } from './redact.js';
import { resolveNpmPath, stripAnsiSequences } from './npm-pty-runner.js';
import type { NpmProcessOptions, NpmProcessResult } from './npm-exec.js';

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_POLL_SLICE_MS = 50;
const STATUS_PENDING = 0;
const STATUS_DONE = 1;
const STATUS_ERROR = 2;

const SECRET_FLAG_PATTERN = /^(?:password|password-file|passwd|pw|passphrase|secret|token|otp|credential|auth(?:|-type|-token)|api[-_]?key|bearer|cookie|userconfig|proxy|registry|cache|ca|cert|key|https-key|sso|scope)$/i;
const SECRET_ENV_NAME_PATTERN = /NPM_CONFIG|PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|OTP|CREDENTIAL|AUTH|API[-_]?KEY|BEARER|COOKIE|ASSERTION|PRIVATE[-_]?KEY/i;
const MINIMAL_ENV_KEYS = ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'USERPROFILE', 'HOME'] as const;

// ---- public types -----------------------------------------------------------

export interface OtpPromptDetector {
  (strippedOutput: string): boolean;
}

export interface OtpCodeSource {
  /** Returns a real one-time code. Called on the MAIN thread, never in the worker. */
  readCode(): { ok: boolean; code?: string; reason?: string };
}

export interface OtpInjectionRunnerOptions {
  npmPath?: string;
  parentEnv?: Readonly<Record<string, string | undefined>>;
  /** Overall wall-clock timeout. Default 30_000. */
  timeoutMs?: number;
  /** Main-thread poll slice while waiting for worker status. Default 50. */
  pollSliceMs?: number;
  /** Secondary gate on the main thread. Injectable for tests. */
  detectOtpPrompt?: OtpPromptDetector;
  /** Worker factory, injectable for tests (fake worker captures stdin writes). */
  workerFactory?: OtpWorkerFactory;
}

export interface OtpSabMeta {
  readonly META_STATUS: number;
  readonly META_EXIT: number;
  readonly META_LEN: number;
  readonly META_OTP_SEEN: number;
  readonly META_CODE_READY: number;
  readonly META_CODE_LEN: number;
  readonly META_INJECTED: number;
  readonly META_RESERVED: number;
}

export interface OtpSabLayout {
  readonly headerFields: number;
  readonly headerBytes: number;
  readonly outputOffset: number;
  readonly outputBytes: number;
  readonly codeOffset: number;
  readonly codeBytes: number;
  readonly meta: OtpSabMeta;
}

/** Single source of truth: worker, main thread and injected fakes all use it. */
export const OTP_SAB_LAYOUT: OtpSabLayout = Object.freeze({
  headerFields: 8,
  headerBytes: 32,
  outputOffset: 32,
  outputBytes: 1024 * 1024,
  codeOffset: 32 + 1024 * 1024,
  codeBytes: 64,
  meta: Object.freeze({
    META_STATUS: 0,
    META_EXIT: 1,
    META_LEN: 2,
    META_OTP_SEEN: 3,
    META_CODE_READY: 4,
    META_CODE_LEN: 5,
    META_INJECTED: 6,
    META_RESERVED: 7
  })
});

export interface OtpWorkerParams {
  readonly buffer: SharedArrayBuffer;
  readonly npmPath: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly pollIntervalMs: number;
  readonly layout: OtpSabLayout;
}

export interface OtpWorkerHandle {
  terminate(): Promise<number>;
}

export type OtpWorkerFactory = (params: OtpWorkerParams) => OtpWorkerHandle;

export interface OtpInjectionCall {
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  options: NpmProcessOptions;
  source: OtpCodeSource;
}

// ---- pure helpers (exported for unit tests) --------------------------------

/**
 * Conservative default detector — a contract-only assumption: npm 11's exact
 * prompt text has not been observed live. A bare `otp` mention does not match.
 */
export function defaultOtpPromptDetector(strippedOutput: string): boolean {
  const value = strippedOutput.toLowerCase();
  if (/one[- ]?time password/.test(value)) return true;
  if (/verification code/.test(value)) return true;
  if (/authenticator/.test(value)) return true;
  if (/2fa code/.test(value)) return true;
  return /\botp\b/.test(value) && /code|password|enter|prompt/.test(value);
}

/** Scrub the exact injected code from echoed output (redact() is insufficient). */
export function scrubCode(value: string, code: string): string {
  if (code.length === 0) return value;
  return value.split(code).join('[REDACTED]');
}

// ---- eval'd worker source ---------------------------------------------------

/**
 * String.raw keeps the ANSI regex escapes literal so the eval'd worker sees the
 * same patterns as the main thread. node-pty is loaded lazily inside the worker;
 * a missing module becomes STATUS_ERROR (fail-closed), not a module-load crash.
 */
const WORKER_SOURCE = String.raw`
const { workerData } = require('node:worker_threads');
const L = workerData.layout;
const M = L.meta;
const meta = new Int32Array(workerData.buffer, 0, L.headerFields);
const out = new Uint8Array(workerData.buffer, L.outputOffset, L.outputBytes);
const codeArea = new Uint8Array(workerData.buffer, L.codeOffset, L.codeBytes);
const enc = new TextEncoder();
const dec = new TextDecoder();

function stripAnsiLocal(value) {
  const withoutOsc = value.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '');
  return withoutOsc.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '');
}
function isOtpPromptLocal(stripped) {
  const s = stripped.toLowerCase();
  if (/one[- ]?time password/.test(s)) return true;
  if (/verification code/.test(s)) return true;
  if (/authenticator/.test(s)) return true;
  if (/2fa code/.test(s)) return true;
  return /\botp\b/.test(s) && /code|password|enter|prompt/.test(s);
}
function publish(text) {
  const bytes = enc.encode(text);
  out.set(bytes.subarray(0, Math.min(bytes.length, out.length)));
  Atomics.store(meta, M.META_LEN, bytes.length);
}
function fail(message) {
  const bytes = enc.encode(message);
  out.set(bytes.subarray(0, Math.min(bytes.length, out.length)));
  Atomics.store(meta, M.META_EXIT, 99);
  Atomics.store(meta, M.META_LEN, bytes.length);
  Atomics.store(meta, M.META_STATUS, 2);
  Atomics.notify(meta, M.META_STATUS);
}

(async () => {
  try {
    const ptyMod = await import('node-pty');
    const pty = ptyMod.default && ptyMod.default.spawn ? ptyMod.default : ptyMod;
    let buf = '';
    let finished = false;
    let otpSeen = false;
    let injected = false;

    const term = pty.spawn(workerData.npmPath, [...workerData.args], {
      name: 'xterm-color', cols: 80, rows: 24,
      cwd: workerData.cwd, env: { ...workerData.env }
    });

    // Worker-local kill timer guarantees the PTY child dies even if the main
    // thread cannot terminate this worker promptly.
    const killTimer = setTimeout(() => { try { term.kill(); } catch {} }, workerData.timeoutMs);

    term.onData((d) => {
      buf += d;
      // Publish raw output + META_LEN on EVERY chunk so the main-thread
      // detector can see the prompt at any time (two-gate design).
      publish(buf);
      if (!otpSeen && isOtpPromptLocal(stripAnsiLocal(buf))) {
        otpSeen = true;
        Atomics.store(meta, M.META_OTP_SEEN, 1);
        Atomics.notify(meta, M.META_OTP_SEEN);
      }
    });

    const codeTimer = setInterval(() => {
      if (Atomics.load(meta, M.META_CODE_READY) !== 1) return;
      clearInterval(codeTimer);
      if (injected) return; // one-shot
      injected = true;
      const len = Atomics.load(meta, M.META_CODE_LEN);
      const code = len > 0
        ? dec.decode(codeArea.subarray(0, Math.min(len, codeArea.length)))
        : '';
      if (code.length > 0) {
        try { term.write(code + '\r'); } catch {}
      }
      // Empty/malformed code area: write nothing but still mark injected
      // (fail closed) — no second prompt will be answered.
      Atomics.store(meta, M.META_INJECTED, 1);
    }, workerData.pollIntervalMs);

    term.onExit(({ exitCode }) => {
      if (finished) return;
      finished = true;
      clearTimeout(killTimer);
      clearInterval(codeTimer);
      // Re-publish the final buffer so a last chunk concurrent with exit is
      // visible before DONE.
      publish(buf);
      Atomics.store(meta, M.META_EXIT, typeof exitCode === 'number' ? exitCode : 1);
      Atomics.store(meta, M.META_STATUS, 1);
      Atomics.notify(meta, M.META_STATUS);
      try { term.kill(); } catch {}
    });
  } catch (error) {
    fail('NPM OTP WORKER ERROR: ' + (error && error.message ? error.message : String(error)));
  }
})();
`;

function defaultWorkerFactory(
  timeoutMs: number,
  pollSliceMs: number
): OtpWorkerFactory {
  return (params) => {
    const meta = new Int32Array(params.buffer, 0, OTP_SAB_LAYOUT.headerFields);
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: {
        buffer: params.buffer,
        layout: OTP_SAB_LAYOUT,
        npmPath: params.npmPath,
        args: [...params.args],
        env: { ...params.env },
        cwd: params.cwd,
        timeoutMs,
        pollIntervalMs: pollSliceMs
      }
    });
    worker.on('error', () => {
      if (Atomics.load(meta, OTP_SAB_LAYOUT.meta.META_STATUS) === STATUS_PENDING) {
        Atomics.store(meta, OTP_SAB_LAYOUT.meta.META_EXIT, 99);
        Atomics.store(meta, OTP_SAB_LAYOUT.meta.META_LEN, 0);
        Atomics.store(meta, OTP_SAB_LAYOUT.meta.META_STATUS, STATUS_ERROR);
        Atomics.notify(meta, OTP_SAB_LAYOUT.meta.META_STATUS);
      }
    });
    return { terminate: () => worker.terminate() };
  };
}

// ---- fail-closed policy (main thread, before worker creation) ---------------

function rejectReason(call: OtpInjectionCall): string | undefined {
  const automation = call.options.brokerAutomation;
  if (!automation.authAutomation || !automation.challengeInspection || automation.providerSelection) {
    return 'explicit authAutomation + challengeInspection opt-in required; providerSelection must be false';
  }
  if (call.options.globalConfigAccess !== 'none') return 'global npm config access is prohibited';
  if (call.options.configMutation !== 'forbidden') return 'npm config mutation is prohibited';
  if (call.options.launcher.kind !== 'pty-stub' || call.options.launcher.verified !== false) {
    return 'only the unverified pty-stub launcher contract is accepted';
  }
  if (!call.source || typeof call.source.readCode !== 'function') {
    return 'a valid OTP code source is required';
  }
  for (const arg of call.args) {
    const flag = arg.replace(/^-{1,2}/, '').split('=', 1)[0]?.toLowerCase() ?? '';
    if (SECRET_FLAG_PATTERN.test(flag) || containsSecret(arg)) {
      return 'secret-bearing argv value=[REDACTED] is prohibited';
    }
  }
  for (const [name, value] of Object.entries(call.env)) {
    if (SECRET_ENV_NAME_PATTERN.test(name) || containsSecret(value)) {
      return 'secret-bearing environment value=[REDACTED] is prohibited';
    }
  }
  return undefined;
}

function blockResult(reason: string): NpmProcessResult {
  return {
    stderr: `NPM OTP INJECTION REJECTED: ${redact(reason)}`,
    exitCode: EXIT_CODES.policyBlock
  };
}

function operationalResult(reason: string): NpmProcessResult {
  return {
    stderr: `NPM OTP INJECTION OPERATIONAL FAILURE: ${redact(reason)}`,
    exitCode: EXIT_CODES.operationalFailure
  };
}

// ---- public factory ---------------------------------------------------------

/**
 * A DIFFERENT call shape from NpmProcessRunner: it cannot be passed as
 * `npmProcessRunner` to runNpmExec. It is a standalone injected boundary.
 */
export function createNpmOtpInjectionRunner(
  options: OtpInjectionRunnerOptions = {}
): (call: OtpInjectionCall) => NpmProcessResult {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const pollSliceMs = options.pollSliceMs ?? DEFAULT_POLL_SLICE_MS;
  const parentEnv = options.parentEnv ?? process.env;
  const detect = options.detectOtpPrompt ?? defaultOtpPromptDetector;
  const factory = options.workerFactory ?? defaultWorkerFactory(timeoutMs, pollSliceMs);
  const npmPathOverride = options.npmPath;
  const layout = OTP_SAB_LAYOUT;
  const totalBytes = layout.codeOffset + layout.codeBytes;

  return (call): NpmProcessResult => {
    const reason = rejectReason(call);
    if (reason !== undefined) return blockResult(reason);

    // Populate env: caller allowlist + minimal parent fallback. Never empty —
    // an empty env block makes ConPTY fail with error code 87.
    const childEnv: Record<string, string> = {};
    for (const key of MINIMAL_ENV_KEYS) {
      const value = parentEnv[key];
      if (typeof value === 'string' && value.length > 0) childEnv[key] = value;
    }
    for (const [name, value] of Object.entries(call.env)) childEnv[name] = value;
    if (Object.keys(childEnv).length === 0) {
      return operationalResult('no usable child environment available');
    }

    const buffer = new SharedArrayBuffer(totalBytes);
    const meta = new Int32Array(buffer, 0, layout.headerFields);
    const out = new Uint8Array(buffer, layout.outputOffset, layout.outputBytes);
    const codeArea = new Uint8Array(buffer, layout.codeOffset, layout.codeBytes);
    const zeroCodeArea = (): void => { codeArea.fill(0); };

    let handle;
    try {
      handle = factory({
        buffer,
        npmPath: resolveNpmPath({ override: npmPathOverride, parentEnv }),
        args: [...call.args],
        env: childEnv,
        cwd: typeof parentEnv.TEMP === 'string' && parentEnv.TEMP.length > 0
          ? parentEnv.TEMP
          : process.cwd(),
        timeoutMs,
        pollIntervalMs: pollSliceMs,
        layout
      });
    } catch {
      return operationalResult('worker factory failed');
    }

    const deadline = Date.now() + timeoutMs;
    let attempted = false;
    let injectedCode = '';
    let timedOut = false;

    try {
      while (true) {
        // Short-slice wait: this is the mechanism that observes META_OTP_SEEN
        // (index 3). A notify on index 3 never wakes a wait on index 0.
        Atomics.wait(meta, layout.meta.META_STATUS, STATUS_PENDING, pollSliceMs);

        const status = Atomics.load(meta, layout.meta.META_STATUS);
        if (status !== STATUS_PENDING) break;

        if (!attempted && Atomics.load(meta, layout.meta.META_OTP_SEEN) === 1) {
          // Mark before reading the source so a failure is never retried.
          attempted = true;
          const len = Atomics.load(meta, layout.meta.META_LEN);
          const bytes = out.subarray(0, Math.min(Math.max(len, 0), out.length));
          const stripped = stripAnsiSequences(new TextDecoder().decode(bytes));

          // Two independent gates must both match (worker regex + detector).
          if (detect(stripped)) {
            // The child may have exited during detection — do not write.
            if (Atomics.load(meta, layout.meta.META_STATUS) === STATUS_PENDING) {
              let read: { ok: boolean; code?: string } = { ok: false };
              try {
                read = call.source.readCode();
              } catch {
                read = { ok: false };
              }
              if (read.ok && typeof read.code === 'string' && read.code.length > 0) {
                injectedCode = read.code;
                const codeBytes = new TextEncoder().encode(injectedCode);
                const written = Math.min(codeBytes.length, codeArea.length);
                codeArea.set(codeBytes.subarray(0, written));
                // LEN must be stored BEFORE READY so the worker sees the final length.
                Atomics.store(meta, layout.meta.META_CODE_LEN, written);
                Atomics.store(meta, layout.meta.META_CODE_READY, 1);
                Atomics.notify(meta, layout.meta.META_CODE_READY);
              } else {
                // Fail closed: no code reaches the worker or stdin.
                Atomics.store(meta, layout.meta.META_CODE_LEN, 0);
                Atomics.store(meta, layout.meta.META_CODE_READY, 1);
                Atomics.notify(meta, layout.meta.META_CODE_READY);
              }
            }
          }
        }

        if (Date.now() >= deadline) {
          timedOut = true;
          break;
        }
      }
    } catch {
      void handle.terminate();
      zeroCodeArea();
      return operationalResult('Atomics.wait is unavailable on this thread');
    }

    if (timedOut) {
      void handle.terminate();
      zeroCodeArea();
      return operationalResult(`PTY OTP injection timed out after ${timeoutMs}ms`);
    }

    const status = Atomics.load(meta, layout.meta.META_STATUS);
    const exitCode = Atomics.load(meta, layout.meta.META_EXIT);
    const len = Atomics.load(meta, layout.meta.META_LEN);
    const raw = new TextDecoder().decode(
      out.subarray(0, Math.min(Math.max(len, 0), out.length))
    );

    if (status === STATUS_ERROR) {
      void handle.terminate();
      zeroCodeArea();
      return operationalResult(raw || 'PTY worker failed');
    }
    if (status !== STATUS_DONE) {
      void handle.terminate();
      zeroCodeArea();
      return operationalResult('PTY worker did not report completion');
    }

    zeroCodeArea();
    // strip + redact are insufficient for a 6-digit numeric code; scrub the
    // exact injected code from echoed stdout before returning.
    const stdout = scrubCode(redact(stripAnsiSequences(raw)), injectedCode);
    return { stdout, stderr: '', exitCode };
  };
}
