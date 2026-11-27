// SPDX-License-Identifier: GPL-3.0-or-later

export interface BenchmarkStats {
  samples: number;
  medianMs: number;
  p95Ms: number;
  minMs: number;
  maxMs: number;
}

function percentile(sorted: readonly number[], fraction: number): number {
  const rank = Math.max(1, Math.ceil(sorted.length * fraction));
  return sorted[rank - 1] ?? sorted[sorted.length - 1] ?? 0;
}

export function summarizeBenchmarkSamples(samplesMs: readonly number[]): BenchmarkStats {
  if (samplesMs.length === 0) {
    throw new Error('benchmark requires a non-empty sample set');
  }
  if (samplesMs.some((sample) => !Number.isFinite(sample))) {
    throw new Error('benchmark samples must all be finite numbers');
  }

  const sorted = [...samplesMs].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const medianMs = sorted.length % 2 === 0
    ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
    : sorted[middle] ?? 0;

  return {
    samples: sorted.length,
    medianMs,
    p95Ms: percentile(sorted, 0.95),
    minMs: sorted[0] ?? 0,
    maxMs: sorted[sorted.length - 1] ?? 0
  };
}
