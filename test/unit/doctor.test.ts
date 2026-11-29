// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import * as benchmarkModule from '../../src/doctor-benchmark.js';
import * as doctorModule from '../../src/doctor.js';
import { routeCommand, type RouteContext } from '../../src/commands.js';
import type { Config } from '../../src/config.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { createLocalDoctorInputs } from '../../src/doctor-edge.js';

type DoctorState =
  | 'READY'
  | 'NEEDS_USER_ACTION'
  | 'NOT_CONFIGURED'
  | 'AUTH_EXPIRED'
  | 'UNSUPPORTED'
  | 'BLOCKED_BY_POLICY';

type DoctorComponentName =
  | 'node'
  | 'npm'
  | 'registry'
  | 'npmLogin'
  | 'npmWhoami'
  | 'keepassCli'
  | 'keepassGui'
  | 'keepassDatabase'
  | 'browser'
  | 'git'
  | 'passkeyMetadata'
  | 'credentialChallenge';

type CompatibilityStatus = 'verified' | 'candidate' | 'unverified';

interface CompatibilityEvidenceRow {
  component: string;
  version: string;
  evidenceSource: string;
  testRecord: string;
  status: CompatibilityStatus;
}

interface DoctorProbeResult {
  state: DoctorState;
  detail: string;
  nextStep?: string;
  evidence?: string;
  probeFailed?: boolean;
}

type DoctorProbeInputs = Record<DoctorComponentName, DoctorProbeResult> & {
  compatibilityRegistry?: readonly CompatibilityEvidenceRow[];
};

interface DoctorSnapshot {
  overallState: DoctorState;
  components: ReadonlyArray<DoctorProbeResult & { name: DoctorComponentName }>;
  compatibility: {
    registry: readonly CompatibilityEvidenceRow[];
    claimPolicy: string;
  };
  manualWindowsGate: string;
  networkPolicy: string;
}

interface DoctorApi {
  DOCTOR_STATES: readonly DoctorState[];
  DOCTOR_COMPONENT_NAMES: readonly DoctorComponentName[];
  EMPTY_COMPATIBILITY_REGISTRY: readonly CompatibilityEvidenceRow[];
  collectDoctorSnapshot(inputs: DoctorProbeInputs): DoctorSnapshot;
  renderDoctorSnapshot(snapshot: DoctorSnapshot): string;
  doctorExitCode(snapshot: DoctorSnapshot): number;
  runDoctor(inputs: DoctorProbeInputs): { exitCode: number; stdout: string; stderr: string };
  createRealDoctorInputs(config: Config): Partial<DoctorProbeInputs>;
  validateCompatibilityRegistry(value: unknown): { ok: boolean; error?: string; rows?: readonly CompatibilityEvidenceRow[] };
  writeCompatibilityRegistry(rows: readonly CompatibilityEvidenceRow[]): string;
}

interface BenchmarkApi {
  summarizeBenchmarkSamples(samplesMs: readonly number[]): {
    samples: number;
    medianMs: number;
    p95Ms: number;
    minMs: number;
    maxMs: number;
  };
}

const doctor = doctorModule as unknown as DoctorApi;
const benchmark = benchmarkModule as unknown as BenchmarkApi;

const SENTINEL = 'ghp_unitDoctorSecret123';

function ready(detail: string, evidence = 'unit fixture'): DoctorProbeResult {
  return { state: 'READY', detail, nextStep: 'none', evidence };
}

function baseInputs(): DoctorProbeInputs {
  return {
    node: ready('path=C:/node.exe; version=v24.22.2'),
    npm: ready('path=C:/npm-cli.js; version=11.19.1'),
    registry: ready('url=https://registry.npmjs.org/'),
    npmLogin: ready('login session fixture'),
    npmWhoami: ready('whoami=publisher'),
    keepassCli: ready('cli=C:/keepassxc-cli.exe'),
    keepassGui: ready('gui=unlocked'),
    keepassDatabase: ready('database=open'),
    browser: ready('browser=chromium'),
    git: ready('git=clean'),
    passkeyMetadata: ready('passkey metadata verified with real challenge'),
    credentialChallenge: ready('real npm WebAuthn challenge passed', 'test-record: challenge-1')
  };
}

test('doctor API exposes all required probe components and six readiness states', () => {
  assert.deepEqual(doctor.DOCTOR_STATES, [
    'READY',
    'NEEDS_USER_ACTION',
    'NOT_CONFIGURED',
    'AUTH_EXPIRED',
    'UNSUPPORTED',
    'BLOCKED_BY_POLICY'
  ]);
  assert.deepEqual([...doctor.DOCTOR_COMPONENT_NAMES].sort(), [
    'browser',
    'credentialChallenge',
    'git',
    'keepassCli',
    'keepassDatabase',
    'keepassGui',
    'node',
    'npm',
    'npmLogin',
    'npmWhoami',
    'passkeyMetadata',
    'registry'
  ]);
});

test('collectDoctorSnapshot applies the documented overall-state precedence', () => {
  const cases: ReadonlyArray<[DoctorState, DoctorState]> = [
    ['READY', 'READY'],
    ['NEEDS_USER_ACTION', 'NEEDS_USER_ACTION'],
    ['NOT_CONFIGURED', 'NOT_CONFIGURED'],
    ['AUTH_EXPIRED', 'AUTH_EXPIRED'],
    ['UNSUPPORTED', 'UNSUPPORTED'],
    ['BLOCKED_BY_POLICY', 'BLOCKED_BY_POLICY']
  ];

  for (const [componentState, expected] of cases) {
    const inputs = baseInputs();
    inputs.node = { state: componentState, detail: `${componentState} fixture`, nextStep: 'inspect node' };
    if (componentState === 'READY') inputs.node = ready('path=C:/node.exe; version=v24.22.2');
    assert.equal(doctor.collectDoctorSnapshot(inputs).overallState, expected, componentState);
  }

  const mixed = baseInputs();
  mixed.node = { state: 'BLOCKED_BY_POLICY', detail: 'blocked' };
  mixed.npm = { state: 'UNSUPPORTED', detail: 'unsupported' };
  mixed.registry = { state: 'AUTH_EXPIRED', detail: 'expired' };
  mixed.git = { state: 'NOT_CONFIGURED', detail: 'missing' };
  mixed.browser = { state: 'NEEDS_USER_ACTION', detail: 'user action' };
  assert.equal(doctor.collectDoctorSnapshot(mixed).overallState, 'BLOCKED_BY_POLICY');
});

test('Passkey metadata alone is never READY without a real challenge result', () => {
  const inputs = baseInputs();
  inputs.passkeyMetadata = ready('KPEX_PASSKEY_CANDIDATE attribute found', 'metadata only');
  inputs.credentialChallenge = {
    state: 'NEEDS_USER_ACTION',
    detail: 'candidate credential; no real challenge',
    evidence: 'candidate'
  };

  const snapshot = doctor.collectDoctorSnapshot(inputs);
  const passkey = snapshot.components.find((component) => component.name === 'passkeyMetadata');
  assert.ok(passkey);
  assert.equal(passkey.state, 'NEEDS_USER_ACTION');
  assert.equal(snapshot.overallState, 'NEEDS_USER_ACTION');
  assert.match(doctor.renderDoctorSnapshot(snapshot), /candidate only/i);
});

test('doctor rendering redacts secrets and names each component with a next step', () => {
  const inputs = baseInputs();
  inputs.node = {
    state: 'READY',
    detail: `path=${SENTINEL}; version=v24.22.2`,
    evidence: `token=${SENTINEL}`,
    nextStep: 'none'
  };
  const output = doctor.renderDoctorSnapshot(doctor.collectDoctorSnapshot(inputs));

  assert.ok(!output.includes(SENTINEL));
  assert.match(output, /\[REDACTED\]/);
  for (const name of doctor.DOCTOR_COMPONENT_NAMES) {
    assert.ok(output.includes(`component=${name}`), name);
  }
  assert.match(output, /manual-windows-gate: PENDING/);
  assert.match(output, /timeout=not-applicable; remote-state=unknown/);
  assert.match(output, /compatibility=0 evidence rows; no version claimed supported/);
});

test('compatibility evidence writer and validator require evidence for verified rows', () => {
  assert.deepEqual(doctor.EMPTY_COMPATIBILITY_REGISTRY, []);
  const valid: readonly CompatibilityEvidenceRow[] = [
    {
      component: 'node',
      version: '24.22.2',
      evidenceSource: 'https://nodejs.org/en/blog/release/v24.22.2',
      testRecord: 'ci:run-42',
      status: 'verified'
    }
  ];
  const written = doctor.writeCompatibilityRegistry(valid);
  const parsed = JSON.parse(written) as unknown;
  assert.equal(doctor.validateCompatibilityRegistry(parsed).ok, true);

  assert.equal(doctor.validateCompatibilityRegistry([
    { component: 'node', version: '24.22.2', evidenceSource: '', testRecord: '', status: 'verified' }
  ]).ok, false);
  assert.equal(doctor.validateCompatibilityRegistry([
    { component: 'node', version: '24.22.2', evidenceSource: 'doc', testRecord: 'local', status: 'candidate' }
  ]).ok, true);
  assert.equal(doctor.validateCompatibilityRegistry([
    { component: 'node', version: '24.22.2', evidenceSource: '', testRecord: '', status: 'supported' }
  ]).ok, false);
});

test('doctorExitCode distinguishes success, policy, unresolved, and operational failure', () => {
  const readySnapshot = doctor.collectDoctorSnapshot(baseInputs());
  assert.equal(doctor.doctorExitCode(readySnapshot), EXIT_CODES.success);

  const blocked = baseInputs();
  blocked.node = { state: 'BLOCKED_BY_POLICY', detail: 'policy' };
  assert.equal(doctor.doctorExitCode(doctor.collectDoctorSnapshot(blocked)), EXIT_CODES.policyBlock);

  const needsAction = baseInputs();
  needsAction.npmLogin = { state: 'NEEDS_USER_ACTION', detail: 'login required' };
  assert.equal(doctor.doctorExitCode(doctor.collectDoctorSnapshot(needsAction)), EXIT_CODES.userActionRequired);

  const failed = baseInputs();
  failed.npmWhoami = { state: 'READY', detail: 'probe failed', probeFailed: true };
  assert.equal(doctor.doctorExitCode(doctor.collectDoctorSnapshot(failed)), EXIT_CODES.operationalFailure);
});

test('routeCommand uses injected doctor inputs and requires explicit local inputs', () => {
  const ready = doctor.runDoctor(baseInputs());
  assert.equal(ready.exitCode, EXIT_CODES.success);
  assert.match(ready.stdout, /doctor: overall READY/);
  assert.equal(ready.stderr, '');

  const routed = routeCommand(['doctor'], { doctorInputs: baseInputs() } satisfies RouteContext);
  assert.equal(routed.exitCode, EXIT_CODES.success);
  assert.match(routed.stdout, /doctor: overall READY/);

  const withLocalInputs = routeCommand(['doctor'], {
    doctorInputs: createLocalDoctorInputs({
      npm_config_user_agent: 'npm/12.1.0 node/v24.1.0',
      npm_execpath: 'C:/npm-cli.js',
      npm_config_registry: 'https://registry.example.invalid/'
    }, 'v24.22.2', 'C:/node.exe')
  } satisfies RouteContext);
  assert.ok(([EXIT_CODES.success, EXIT_CODES.policyBlock, EXIT_CODES.userActionRequired] as number[]).includes(withLocalInputs.exitCode));
  assert.match(withLocalInputs.stdout, /^doctor: overall /m);
});

test('createRealDoctorInputs is opt-in and spawns nothing in offline mode', () => {
  assert.deepEqual(doctor.createRealDoctorInputs({} as unknown as Config), {});
  assert.deepEqual(doctor.createRealDoctorInputs({ probeMode: 'offline' } as unknown as Config), {});
});

test('benchmark stats report sample count, median, p95, min, and max', () => {
  const stats = benchmark.summarizeBenchmarkSamples([10, 1, 5, 3, 8, 2, 9, 4, 7, 6]);
  assert.equal(stats.samples, 10);
  assert.equal(stats.minMs, 1);
  assert.equal(stats.maxMs, 10);
  assert.equal(stats.medianMs, 5.5);
  assert.equal(stats.p95Ms, 10);
  assert.throws(() => benchmark.summarizeBenchmarkSamples([]), /non-empty/);
  assert.throws(() => benchmark.summarizeBenchmarkSamples([1, Number.NaN]), /finite/);
});
