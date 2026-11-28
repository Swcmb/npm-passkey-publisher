// SPDX-License-Identifier: GPL-3.0-or-later
import { arch, platform, release } from 'node:os';
import { performance } from 'node:perf_hooks';
import { collectDoctorSnapshot } from '../src/doctor.js';
import { summarizeBenchmarkSamples } from '../src/doctor-benchmark.js';
import { createLocalDoctorInputs } from '../src/doctor-edge.js';

const DEFAULT_SAMPLES = 50;

function parseSamples(value: string | undefined): number {
  if (value === undefined) return DEFAULT_SAMPLES;
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : DEFAULT_SAMPLES;
}

function npmVersion(userAgent: string | undefined): string {
  const match = userAgent?.match(/(?:^|\s)npm\/([^\s]+)/);
  return match?.[1] ?? 'unknown';
}

const samples = parseSamples(process.env.DOCTOR_BENCHMARK_SAMPLES);
const durations: number[] = [];

for (let index = 0; index < samples; index += 1) {
  const started = performance.now();
  collectDoctorSnapshot(createLocalDoctorInputs());
  durations.push(performance.now() - started);
}

const stats = summarizeBenchmarkSamples(durations);
const lines = [
  'benchmark:doctor mode=offline-local',
  `sample_count=${stats.samples}`,
  `median_ms=${stats.medianMs.toFixed(4)}`,
  `p95_ms=${stats.p95Ms.toFixed(4)}`,
  `min_ms=${stats.minMs.toFixed(4)}`,
  `max_ms=${stats.maxMs.toFixed(4)}`,
  `environment: os=${platform()} ${release()} arch=${arch()} node=${process.version} npm=${npmVersion(process.env.npm_config_user_agent)}`,
  'threshold: assumed 5s - NOT YET ACCEPTED',
  'manual-windows-gate: PENDING',
  'network-probes: disabled; no npm account, Passkey, KeePassXC, browser, OIDC, or remote write probe ran'
];

process.stdout.write(`${lines.join('\n')}\n`);
