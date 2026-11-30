// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import * as doctorModule from '../../src/doctor.js';
import * as edgeModule from '../../src/doctor-edge.js';
import { routeCommand, type RouteContext } from '../../src/commands.js';
import type { Config } from '../../src/config.js';
import { EXIT_CODES } from '../../src/exit-codes.js';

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

interface DoctorProbeResult {
  state: DoctorState;
  detail: string;
  nextStep?: string;
  evidence?: string;
  probeFailed?: boolean;
}

type DoctorProbeInputs = Record<DoctorComponentName, DoctorProbeResult>;

interface DoctorApi {
  DOCTOR_COMPONENT_NAMES: readonly DoctorComponentName[];
  EMPTY_COMPATIBILITY_REGISTRY: readonly unknown[];
  createRealDoctorInputs(config: Config): Partial<DoctorProbeInputs>;
}

interface EdgeApi {
  createLocalDoctorInputs(
    env?: Record<string, string | undefined>,
    nodeVersion?: string,
    nodePath?: string
  ): DoctorProbeInputs;
  createDoctorInputs(
    config: Config,
    env?: Record<string, string | undefined>,
    nodeVersion?: string,
    nodePath?: string
  ): DoctorProbeInputs;
}

const doctor = doctorModule as unknown as DoctorApi;
const edge = edgeModule as unknown as EdgeApi;

function ready(detail: string, evidence = 'integration fixture'): DoctorProbeResult {
  return { state: 'READY', detail, nextStep: 'none', evidence };
}

function baseInputs(): DoctorProbeInputs {
  return {
    node: ready('path=C:/node.exe; version=v24.22.2'),
    npm: ready('path=C:/npm-cli.js; version=11.19.1'),
    registry: ready('url=https://registry.npmjs.org/'),
    npmLogin: ready('login fixture'),
    npmWhoami: ready('whoami=publisher'),
    keepassCli: ready('cli available'),
    keepassGui: ready('gui unlocked'),
    keepassDatabase: ready('database open'),
    browser: ready('browser available'),
    git: ready('git clean'),
    passkeyMetadata: ready('metadata verified with real challenge'),
    credentialChallenge: ready('real npm WebAuthn challenge passed', 'test-record: challenge-1')
  };
}

const STATUS_FIXTURES: ReadonlyArray<[DoctorState, (inputs: DoctorProbeInputs) => void]> = [
  ['READY', () => undefined],
  ['NEEDS_USER_ACTION', (inputs) => {
    inputs.npmLogin = { state: 'NEEDS_USER_ACTION', detail: 'run npm login', nextStep: 'authorize login check' };
  }],
  ['NOT_CONFIGURED', (inputs) => {
    inputs.registry = { state: 'NOT_CONFIGURED', detail: 'registry URL missing', nextStep: 'set registry URL' };
  }],
  ['AUTH_EXPIRED', (inputs) => {
    inputs.npmWhoami = { state: 'AUTH_EXPIRED', detail: 'session expired', nextStep: 'renew session' };
  }],
  ['UNSUPPORTED', (inputs) => {
    inputs.browser = { state: 'UNSUPPORTED', detail: 'browser engine unsupported', nextStep: 'choose supported engine' };
  }],
  ['BLOCKED_BY_POLICY', (inputs) => {
    inputs.git = { state: 'BLOCKED_BY_POLICY', detail: 'remote write blocked by policy', nextStep: 'request policy review' };
  }]
];

for (const [state, mutate] of STATUS_FIXTURES) {
  test(`doctor integration reports overall ${state} from an injected fixture`, () => {
    const inputs = baseInputs();
    mutate(inputs);
    const result = routeCommand(['doctor'], { doctorInputs: inputs } satisfies RouteContext);
    const expectedExit = state === 'READY'
      ? EXIT_CODES.success
      : state === 'BLOCKED_BY_POLICY'
        ? EXIT_CODES.policyBlock
        : EXIT_CODES.userActionRequired;

    assert.equal(result.exitCode, expectedExit, state);
    assert.equal(result.stderr, '');
    assert.match(result.stdout, new RegExp(`doctor: overall ${state}`));
    assert.match(result.stdout, /manual-windows-gate: PENDING/);
    for (const name of doctor.DOCTOR_COMPONENT_NAMES) {
      assert.ok(result.stdout.includes(`component=${name}`), name);
    }
  });
}

test('doctor integration separates candidate Passkey metadata from a real challenge', () => {
  const candidate = baseInputs();
  candidate.passkeyMetadata = {
    state: 'NEEDS_USER_ACTION',
    detail: 'KPEX_PASSKEY_CANDIDATE detected',
    evidence: 'candidate',
    nextStep: 'run authorized real WebAuthn challenge'
  };
  candidate.credentialChallenge = {
    state: 'NEEDS_USER_ACTION',
    detail: 'candidate only; no real challenge passed',
    evidence: 'candidate'
  };
  const candidateOutput = routeCommand(['doctor'], { doctorInputs: candidate } satisfies RouteContext).stdout;
  assert.match(candidateOutput, /candidate only/i);
  assert.match(candidateOutput, /component=passkeyMetadata state=NEEDS_USER_ACTION/);

  const real = baseInputs();
  const realOutput = routeCommand(['doctor'], { doctorInputs: real } satisfies RouteContext).stdout;
  assert.match(realOutput, /component=credentialChallenge state=READY/);
  assert.match(realOutput, /real npm WebAuthn challenge passed/);
});

test('doctor integration ships an empty compatibility registry by default', () => {
  assert.deepEqual(doctor.EMPTY_COMPATIBILITY_REGISTRY, []);
  const output = routeCommand(['doctor'], { doctorInputs: baseInputs() } satisfies RouteContext).stdout;
  assert.match(output, /compatibility=0 evidence rows; no version claimed supported/);
});

test('edge inputs are derived from environment only and never invoke external probes', () => {
  const inputs = edge.createLocalDoctorInputs({
    npm_config_user_agent: 'npm/12.1.0 node/v24.1.0',
    npm_execpath: 'C:/npm-cli.js',
    npm_config_registry: 'https://registry.example.invalid/',
    KEEPASSXC_CLI_PATH: 'C:/keepassxc-cli.exe',
    KPEX_PASSKEY_CANDIDATE: '1'
  }, 'v24.22.2', 'C:/node.exe');

  assert.equal(inputs.node.state, 'READY');
  assert.match(inputs.node.detail, /C:\/node\.exe/);
  assert.equal(inputs.npm.state, 'READY');
  assert.match(inputs.npm.detail, /12\.1\.0/);
  assert.equal(inputs.registry.state, 'READY');
  assert.match(inputs.registry.detail, /registry\.example\.invalid/);
  assert.equal(inputs.npmWhoami.state, 'NEEDS_USER_ACTION');
  assert.equal(inputs.passkeyMetadata.state, 'NEEDS_USER_ACTION');
  assert.equal(inputs.credentialChallenge.state, 'NEEDS_USER_ACTION');
  assert.equal(inputs.credentialChallenge.evidence, 'candidate');
});

test('real probes report node version with evidence', () => {
  const inputs = doctor.createRealDoctorInputs({ probeMode: 'local' } as unknown as Config);
  const node = inputs.node;
  assert.ok(node);
  assert.equal(node.state, 'READY');
  assert.match(node.detail, new RegExp(process.version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(node.evidence ?? '', /^source=.*observedAt=\d{4}-\d{2}-\d{2}T/);

  const npm = inputs.npm;
  assert.ok(npm);
  assert.equal(npm.state, 'READY');
  const npmSource = process.platform === 'win32'
    ? `${process.env.ComSpec ?? 'cmd.exe'} /c npm --version`
    : 'npm --version';
  assert.ok(npm.evidence?.startsWith(`source=${npmSource}; observedAt=`), npm.evidence);
  assert.match(npm.evidence ?? '', /source=.*observedAt=\d{4}-\d{2}-\d{2}T/);

  assert.deepEqual(Object.keys(inputs).sort(), ['browser', 'git', 'keepassCli', 'node', 'npm']);
});

test('offline mode performs no process spawn', () => {
  const inputs = doctor.createRealDoctorInputs({} as unknown as Config);
  assert.deepEqual(inputs, {});
  assert.deepEqual(doctor.createRealDoctorInputs({ probeMode: 'offline' } as unknown as Config), {});
});

test('doctor inputs overlay real probes only when opted in', () => {
  const env = {
    npm_config_user_agent: 'npm/12.1.0 node/v24.1.0',
    npm_execpath: 'C:/npm-cli.js',
    npm_config_registry: 'https://registry.example.invalid/'
  };
  const offline = edge.createDoctorInputs({} as unknown as Config, env, 'v24.22.2', 'C:/node.exe');
  assert.deepEqual(offline, edge.createLocalDoctorInputs(env, 'v24.22.2', 'C:/node.exe'));

  const optedIn = edge.createDoctorInputs({ probeMode: 'local' } as unknown as Config, env, 'v24.22.2', 'C:/node.exe');
  assert.match(optedIn.node.detail, new RegExp(process.version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.equal(optedIn.registry.detail, offline.registry.detail);
});
