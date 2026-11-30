// SPDX-License-Identifier: GPL-3.0-or-later
import type { PtyWorkerFactory, PtyWorkerHandle } from '../../src/npm-pty-runner.js';

export interface StrictPtyWorkerOptions {
  /** Bytes written to the shared output buffer as the PTY stream. */
  output?: string;
  exitCode?: number;
  /** Simulate native spawn failure (worker sets status=2 with an error message). */
  spawnError?: string;
  /** Delay before the worker signals completion, in ms. */
  delayMs?: number;
  /** Called when the worker is terminated by the runner (timeout path). */
  onTerminate?: () => void;
}

export interface StrictPtyWorkerProbe {
  factory: PtyWorkerFactory;
  calls: Array<{ npmPath: string; args: readonly string[]; env: Readonly<Record<string, string>> }>;
  terminated: boolean;
}

/**
 * Strict fake worker: captures spawn params, fills the SAB synchronously (or
 * after a short delay), never creates a real thread or node-pty process.
 */
export function createStrictPtyWorker(options: StrictPtyWorkerOptions = {}): StrictPtyWorkerProbe {
  const calls: StrictPtyWorkerProbe['calls'] = [];
  let terminated = false;
  const factory: PtyWorkerFactory = (params) => {
    calls.push({
      npmPath: params.npmPath,
      args: [...params.args],
      env: { ...params.env }
    });
    const meta = new Int32Array(params.buffer, 0, 4);
    const out = new Uint8Array(params.buffer, 16, params.buffer.byteLength - 16);
    const encoder = new TextEncoder();
    const signal = () => {
      if (terminated) return; // runner already gave up (timeout path)
      if (options.spawnError !== undefined) {
        const bytes = encoder.encode(options.spawnError);
        out.set(bytes.subarray(0, Math.min(bytes.length, out.length)));
        Atomics.store(meta, 1, 99);
        Atomics.store(meta, 2, bytes.length);
        Atomics.store(meta, 0, 2);
      } else {
        const bytes = encoder.encode(options.output ?? '');
        out.set(bytes.subarray(0, Math.min(bytes.length, out.length)));
        Atomics.store(meta, 1, options.exitCode ?? 0);
        Atomics.store(meta, 2, bytes.length);
        Atomics.store(meta, 0, 1);
      }
      Atomics.notify(meta, 0);
    };
    if (options.delayMs && options.delayMs > 0) {
      setTimeout(signal, options.delayMs);
    } else {
      signal();
    }
    const handle: PtyWorkerHandle = {
      terminate: () => {
        terminated = true;
        options.onTerminate?.();
        return Promise.resolve(0);
      }
    };
    return handle;
  };
  return {
    factory,
    calls,
    get terminated() { return terminated; }
  };
}
