// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Scripted fake worker for the OTP injection bridge. It runs a REAL Worker
 * thread (so the main thread's synchronous Atomics.wait loop can observe the
 * protocol transitions) but spawns NO node-pty process and NO npm CLI.
 *
 * It drives the exact SAB protocol the real worker will drive, using the
 * layout supplied on OtpWorkerParams (never hardcoded offsets), and captures
 * the "term.write(code + '\r')" call so tests can prove stdin injection.
 */
import { Worker } from 'node:worker_threads';
import type {
  OtpWorkerFactory,
  OtpWorkerHandle,
  OtpSabLayout
} from '../../src/npm-otp-injection.js';

export interface StrictOtpWorkerOptions {
  /** Raw PTY output published before the prompt (may contain ANSI/OSC). */
  output?: string;
  /** Prompt text appended to output and published with META_LEN before OTP_SEEN. */
  promptText?: string;
  /** Worker-side built-in detector sets META_OTP_SEEN. Default true. */
  emitOtpSeen?: boolean;
  /** Delay before the worker publishes prompt output, in ms. Default 0. */
  delayMs?: number;
  /** Simulate the PTY echoing a typed code back into stdout. */
  echoCode?: boolean;
  /** Exit code published on DONE. Default 0. */
  exitCode?: number;
  /** Simulate a native/worker failure -> STATUS_ERROR with redacted text. */
  spawnError?: string;
  /** OTP_SEEN is set but CODE_READY never arrives; runner must hit timeout. */
  neverReady?: boolean;
}

export interface OtpSpawnCall {
  npmPath: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
}

export interface StrictOtpWorkerProbe {
  factory: OtpWorkerFactory;
  calls: OtpSpawnCall[];
  /** Values passed to term.write(), in order. */
  writes: string[];
  /** Number of terminate() calls made by the runner. */
  terminateCount: number;
  /** Read the shared code area bytes at call time (for zeroing assertions). */
  readCodeArea(): Uint8Array;
}

type WorkerMessage =
  | { type: 'spawn'; call: OtpSpawnCall }
  | { type: 'write'; value: string };

const WORKER_SOURCE = `
const { workerData, parentPort } = require('node:worker_threads');
const L = workerData.layout;
const meta = new Int32Array(workerData.buffer, 0, L.headerFields);
const out = new Uint8Array(workerData.buffer, L.outputOffset, L.outputBytes);
const codeArea = new Uint8Array(workerData.buffer, L.codeOffset, L.codeBytes);
const enc = new TextEncoder();
const dec = new TextDecoder();
const opt = workerData.options;

function publish(text) {
  const bytes = enc.encode(text);
  out.set(bytes.subarray(0, Math.min(bytes.length, out.length)));
  Atomics.store(meta, L.meta.META_LEN, bytes.length);
}
function done(code) {
  Atomics.store(meta, L.meta.META_EXIT, code);
  Atomics.store(meta, L.meta.META_STATUS, 1);
  Atomics.notify(meta, L.meta.META_STATUS);
}

parentPort.postMessage({ type: 'spawn', call: {
  npmPath: workerData.npmPath,
  args: [...workerData.args],
  env: { ...workerData.env }
} });

const start = () => {
  if (opt.spawnError !== undefined) {
    const bytes = enc.encode(opt.spawnError);
    out.set(bytes.subarray(0, Math.min(bytes.length, out.length)));
    Atomics.store(meta, L.meta.META_EXIT, 99);
    Atomics.store(meta, L.meta.META_LEN, bytes.length);
    Atomics.store(meta, L.meta.META_STATUS, 2);
    Atomics.notify(meta, L.meta.META_STATUS);
    return;
  }
  const text = (opt.output || '') + (opt.promptText || '');
  // Publish raw output + META_LEN BEFORE setting META_OTP_SEEN.
  publish(text);
  if (opt.emitOtpSeen !== false && opt.promptText) {
    Atomics.store(meta, L.meta.META_OTP_SEEN, 1);
    Atomics.notify(meta, L.meta.META_OTP_SEEN);
  }
  if (opt.neverReady) return; // wait for the runner's timeout/terminate

  const timer = setInterval(() => {
    if (Atomics.load(meta, L.meta.META_CODE_READY) !== 1) return;
    clearInterval(timer);
    const len = Atomics.load(meta, L.meta.META_CODE_LEN);
    const code = len > 0
      ? dec.decode(codeArea.subarray(0, Math.min(len, codeArea.length)))
      : '';
    if (code.length > 0) {
      parentPort.postMessage({ type: 'write', value: code + '\\r' });
    }
    if (opt.echoCode && code.length > 0) {
      publish(text + '\\n' + code);
    }
    Atomics.store(meta, L.meta.META_INJECTED, 1);
    setTimeout(() => done(typeof opt.exitCode === 'number' ? opt.exitCode : 0), 0);
  }, 5);
};

if (opt.delayMs && opt.delayMs > 0) setTimeout(start, opt.delayMs);
else start();
`;

/**
 * Strict fake worker: captures spawn params + term.write(), drives the SAB
 * protocol from a real thread, and counts terminate() calls. No real PTY/npm.
 */
export function createStrictOtpWorker(options: StrictOtpWorkerOptions = {}): StrictOtpWorkerProbe {
  const calls: OtpSpawnCall[] = [];
  const writes: string[] = [];
  let terminateCount = 0;
  let latestBuffer: SharedArrayBuffer | undefined;
  let latestLayout: OtpSabLayout | undefined;

  const factory: OtpWorkerFactory = (params) => {
    latestBuffer = params.buffer;
    latestLayout = params.layout as OtpSabLayout;
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: {
        buffer: params.buffer,
        layout: params.layout,
        npmPath: params.npmPath,
        args: [...params.args],
        env: { ...params.env },
        options: { ...options }
      }
    });
    worker.on('message', (message: WorkerMessage) => {
      if (message.type === 'spawn') calls.push(message.call);
      else if (message.type === 'write') writes.push(message.value);
    });
    worker.on('error', () => {
      // Fail-closed: protocol still surfaces through SAB status; no crash.
    });
    const handle: OtpWorkerHandle = {
      terminate: () => {
        terminateCount += 1;
        return worker.terminate();
      }
    };
    return handle;
  };

  return {
    factory,
    calls,
    writes,
    get terminateCount() { return terminateCount; },
    readCodeArea(): Uint8Array {
      if (!latestBuffer || !latestLayout) return new Uint8Array(0);
      const { codeOffset, codeBytes } = latestLayout as OtpSabLayout;
      return new Uint8Array(latestBuffer as SharedArrayBuffer, codeOffset, codeBytes).slice();
    }
  };
}

/** Give the worker thread's postMessage callbacks time to reach the main thread. */
export async function flushWorkerMessages(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

/** Re-exported so tests/specs agree on the type name. */
export type { OtpSabLayout };
