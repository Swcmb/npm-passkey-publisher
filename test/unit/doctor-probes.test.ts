// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Unit tests for the opt-in Doctor real environment probes (Phase 1).
 * All cases inject env / exec / exists / now / platform / paths, so they run
 * zero real processes and are host-independent.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDoctorRealProbes,
  type DoctorProbeDeps
} from '../../src/doctor-probes.js';
import {
  DOCTOR_COMPONENT_NAMES,
  collectDoctorSnapshot,
  doctorExitCode,
  renderDoctorSnapshot,
  runDoctor,
  type DoctorEvidence,
  type DoctorProbeInputs
} from '../../src/doctor.js';
import {
  createDoctorInputs,
  createLocalDoctorInputs
} from '../../src/doctor-edge.js';
import { createStatusOverviewInputs } from '../../src/status-edge.js';
import {
  runStatusOverview,
  type StatusOverviewReadModel
} from '../../src/status-workflow.js';

const NOW = new Date('2026-11-29T12:00:00.000Z');
const ISO = NOW.toISOString();

interface Spy {
  readonly deps: DoctorProbeDeps;
  readonly execCalls: () => number;
  readonly existsCalls: () => number;
  readonly nowCalls: () => number;
}

function env(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { PATH: '', ...overrides };
}

function spy(options: {
  env?: NodeJS.ProcessEnv;
  exec?: (command: string, args: readonly string[], timeoutMs: number) => string;
  exists?: (candidatePath: string) => boolean;
  platform?: NodeJS.Platform;
  nodePath?: string;
  npmPath?: string;
} = {}): Spy {
  let execCount = 0;
  let existsCount = 0;
  let nowCount = 0;
  const deps: DoctorProbeDeps = {
    env: options.env ?? env(),
    exec: (command, args, timeoutMs) => {
      execCount++;
      return options.exec ? options.exec(command, args, timeoutMs) : 'v1.2.3';
    },
    exists: (candidatePath) => {
      existsCount++;
      return options.exists ? options.exists(candidatePath) : false;
    },
    now: () => {
      nowCount++;
      return NOW;
    },
    platform: options.platform ?? 'win32',
    nodePath: options.nodePath ?? 'C:/tools/node.exe',
    ...(options.npmPath !== undefined ? { npmPath: options.npmPath } : {})
  };
  return {
    deps,
    execCalls: () => execCount,
    existsCalls: () => existsCount,
    nowCalls: () => nowCount
  };
}

function localEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return env({
    NPM_PASSKEY_DOCTOR_PROBE_MODE: 'local',
    PATH: 'C:/browsers',
    ...extra
  });
}

function offlineBase(): DoctorProbeInputs {
  return createLocalDoctorInputs(env());
}

test('offline default: no probe calls, empty result, no clock read', () => {
  const s = spy({ env: env() });
  const probes = createDoctorRealProbes(s.deps);
  assert.deepEqual(probes, {});
  assert.equal(s.execCalls(), 0);
  assert.equal(s.existsCalls(), 0);
  assert.equal(s.nowCalls(), 0);
});

test('invalid PROBE_MODE value fails closed to offline and is not echoed', () => {
  const s = spy({ env: env({ NPM_PASSKEY_DOCTOR_PROBE_MODE: 'LOCAL' }) });
  const probes = createDoctorRealProbes(s.deps);
  assert.deepEqual(probes, {});
  assert.equal(s.execCalls(), 0);
  assert.ok(!JSON.stringify(probes).includes('LOCAL'));
});

test('local mode: five successful probes carry path, version, source, ISO observedAt and observed status', () => {
  const s = spy({
    env: localEnv({ KEEPASSXC_CLI_PATH: 'C:/tools/keepassxc-cli.exe' }),
    exists: (p) => p.toLowerCase().includes('msedge') || p.toLowerCase().includes('keepassxc')
  });
  const probes = createDoctorRealProbes(s.deps);
  for (const name of ['node', 'npm', 'keepassCli', 'browser', 'git'] as const) {
    const result = probes[name];
    assert.ok(result, `missing probe result for ${name}`);
    assert.equal(result.state, 'READY');
    assert.match(result.detail ?? '', /^path=.+; version=v1\.2\.3$/);
    assert.equal(result.probeFailed, undefined);
    assert.equal(result.evidenceDetail?.observedAt, ISO);
    // npm path is unresolved in this fixture (no npm_execpath), so it is honestly
    // marked candidate; the other four probes are directly observed.
    assert.equal(result.evidenceDetail?.status, name === 'npm' ? 'candidate' : 'observed');
    assert.ok((result.evidenceDetail?.source ?? '').length > 0);
  }
  assert.ok(s.execCalls() >= 5, 'expected five version commands');
  assert.ok(s.existsCalls() >= 1, 'expected existence checks');
});

test('npm path honesty: unresolved npm path is candidate, comspec is never reported as npm path', () => {
  const s = spy({ env: localEnv(), npmPath: undefined });
  const probes = createDoctorRealProbes(s.deps);
  const npm = probes.npm;
  assert.ok(npm);
  assert.match(npm.detail ?? '', /^path=npm \(command name only\); version=/);
  assert.equal(npm.evidenceDetail?.status, 'candidate');
  assert.ok(!(npm.detail ?? '').includes('cmd.exe'), 'shell path leaked as npm path');
});

test('npm path honesty: injected absolute npmPath is reported as observed', () => {
  const s = spy({ env: localEnv({ npm_execpath: 'C:/npm/npm-cli.js' }) });
  const probes = createDoctorRealProbes(s.deps);
  const npm = probes.npm;
  assert.ok(npm);
  assert.match(npm.detail ?? '', /^path=C:\/npm\/npm-cli\.js; version=/);
  assert.equal(npm.evidenceDetail?.status, 'observed');
});

test('win32 npm uses COMSPEC /c npm --version; non-win32 uses npm --version', () => {
  const calls: Array<{ command: string; args: readonly string[] }> = [];
  const s = spy({
    env: localEnv({ COMSPEC: 'C:/Windows/System32/cmd.exe' }),
    exec: (command, args) => {
      calls.push({ command, args });
      return 'v1.2.3';
    },
    exists: () => false
  });
  createDoctorRealProbes(s.deps);
  const npmCall = calls.find((c) => c.args.includes('npm --version'));
  assert.ok(npmCall);
  assert.equal(npmCall.command, 'C:/Windows/System32/cmd.exe');
  assert.deepEqual(npmCall.args, ['/c', 'npm --version']);

  const linuxCalls: Array<{ command: string; args: readonly string[] }> = [];
  const l = spy({
    env: env({ NPM_PASSKEY_DOCTOR_PROBE_MODE: 'local', PATH: '/usr/bin' }),
    platform: 'linux',
    exec: (command, args) => {
      linuxCalls.push({ command, args });
      return 'v1.2.3';
    }
  });
  createDoctorRealProbes(l.deps);
  assert.ok(linuxCalls.some((c) => c.command === 'npm' && c.args[0] === '--version'));
});

test('failure matrix: non-zero exit, empty output, thrown exec and timeout fail closed with fixed reasons', () => {
  const failures: Array<(command: string, args: readonly string[], timeoutMs: number) => string> = [
    () => { throw new Error('npm ERR! ghp_secretToken123'); },
    () => '',
    (_command, _args, timeoutMs) => {
      assert.equal(timeoutMs, 5000);
      throw new Error('ETIMEDOUT');
    }
  ];
  for (const fail of failures) {
    const s = spy({
      env: localEnv({ KEEPASSXC_CLI_PATH: 'C:/tools/keepassxc-cli.exe' }),
      exec: fail,
      exists: () => true
    });
    const probes = createDoctorRealProbes(s.deps);
    const node = probes.node;
    assert.ok(node);
    assert.equal(node.state, 'NOT_CONFIGURED');
    assert.equal(node.probeFailed, true);
    assert.equal(node.evidenceDetail?.status, 'unavailable');
    assert.ok(!JSON.stringify(node).includes('ghp_secretToken123'));
    assert.ok(!(node.detail ?? '').includes('ETIMEDOUT'));
  }
});

test('timeout with probeFailed maps to operational failure exit 1', () => {
  const s = spy({
    env: localEnv(),
    exec: () => { throw new Error('ETIMEDOUT'); }
  });
  const probes = createDoctorRealProbes(s.deps);
  const result = runDoctor({ ...offlineBase(), ...probes, probeMode: 'local', networkProbe: false });
  assert.equal(doctorExitCode(collectDoctorSnapshot({ ...offlineBase(), ...probes, probeMode: 'local', networkProbe: false })), 1);
  assert.equal(result.exitCode, 1);
});

test('keepassCli absent: NOT_CONFIGURED without probeFailed and without exec', () => {
  const s = spy({ env: localEnv(), exec: () => { throw new Error('should not run'); } });
  const probes = createDoctorRealProbes(s.deps);
  const keepass = probes.keepassCli;
  assert.ok(keepass);
  assert.equal(keepass.state, 'NOT_CONFIGURED');
  assert.equal(keepass.probeFailed, false);
});

test('browser detection: win32 Edge wins over Chrome, never bundled Chromium', () => {
  const s = spy({
    env: localEnv(),
    exists: (p) => p.toLowerCase().includes('msedge') || p.toLowerCase().includes('chrome')
  });
  const probes = createDoctorRealProbes(s.deps);
  const browser = probes.browser;
  assert.ok(browser);
  assert.equal(browser.state, 'READY');
  assert.match(browser.evidenceDetail?.source ?? '', /msedge/);
  assert.ok(!JSON.stringify(probes).includes('chromium'));
  assert.ok(!JSON.stringify(probes).includes('chromium-1255'));
});

test('browser detection: linux uses microsoft-edge, darwin uses .app bundle', () => {
  const linux = spy({
    env: env({ NPM_PASSKEY_DOCTOR_PROBE_MODE: 'local', PATH: '/usr/bin' }),
    platform: 'linux',
    exists: (p) => p.includes('microsoft-edge')
  });
  const linuxBrowser = createDoctorRealProbes(linux.deps).browser;
  assert.equal(linuxBrowser?.state, 'READY');
  assert.match(linuxBrowser?.detail ?? '', /microsoft-edge/);

  const darwin = spy({
    env: env({ NPM_PASSKEY_DOCTOR_PROBE_MODE: 'local', PATH: '/Applications' }),
    platform: 'darwin',
    exists: (p) => p.includes('Google Chrome.app/Contents/MacOS/Google Chrome')
  });
  const darwinBrowser = createDoctorRealProbes(darwin.deps).browser;
  assert.equal(darwinBrowser?.state, 'READY');
  assert.match(darwinBrowser?.detail ?? '', /Google Chrome\.app/);
});

test('child env contains only allowlisted names and no secret-pattern key/value', () => {
  const s = spy({
    env: localEnv({
      COMSPEC: 'C:/Windows/System32/cmd.exe',
      LOCALAPPDATA: 'C:/Users/AppData/Local',
      NPM_CONFIG_TOKEN: 'ghp_secretToken123',
      KEEPASSXC_CLI_PATH: 'C:/tools/keepassxc-cli.exe'
    }),
    exists: () => true,
    exec: () => 'v1.2.3'
  });
  // The injected exec closure does not receive the child env directly; the
  // allowlist assertion lives in the security suite via an execFileSync spy.
  // Here we verify no parent secret can surface in any returned evidence.
  const probes = createDoctorRealProbes(s.deps);
  assert.ok(!JSON.stringify(probes).includes('ghp_secretToken123'));
  assert.ok(!JSON.stringify(probes).includes('NPM_CONFIG_TOKEN'));
});

test('NETWORK_PROBE=1 blocks npmWhoami with fixed reason in offline and local modes, exit 3', () => {
  for (const mode of [undefined, 'local']) {
    const extra: Record<string, string> = { NPM_PASSKEY_DOCTOR_NETWORK_PROBE: '1' };
    if (mode !== undefined) {
      extra.NPM_PASSKEY_DOCTOR_PROBE_MODE = mode;
      extra.PATH = 'C:/browsers';
    }
    const s = spy({ env: env(extra), exists: () => false, exec: () => 'v1.2.3' });
    const probes = createDoctorRealProbes(s.deps);
    const whoami = probes.npmWhoami;
    assert.ok(whoami);
    assert.equal(whoami.state, 'BLOCKED_BY_POLICY');
    assert.equal(whoami.detail, 'network-probe-not-implemented; no registry identity request sent');
    assert.equal(whoami.evidenceDetail?.source, 'registry-identity-policy');
    const inputs: DoctorProbeInputs = {
      ...offlineBase(),
      ...probes,
      probeMode: mode === 'local' ? 'local' : 'offline',
      networkProbe: true
    };
    const snapshot = collectDoctorSnapshot(inputs);
    assert.equal(snapshot.overallState, 'BLOCKED_BY_POLICY');
    assert.equal(doctorExitCode(snapshot), 3);
  }
});

test('exit precedence: a failed local probe outranks a simultaneous policy block', () => {
  const s = spy({
    env: localEnv({ NPM_PASSKEY_DOCTOR_NETWORK_PROBE: '1' }),
    exec: () => { throw new Error('ETIMEDOUT'); }
  });
  const probes = createDoctorRealProbes(s.deps);
  const inputs: DoctorProbeInputs = {
    ...offlineBase(),
    ...probes,
    probeMode: 'local',
    networkProbe: true
  };
  const snapshot = collectDoctorSnapshot(inputs);
  assert.equal(snapshot.overallState, 'BLOCKED_BY_POLICY');
  assert.equal(doctorExitCode(snapshot), 1);
});

test('networkPolicy has four exact values derived from probeMode and networkProbe', () => {
  const cases: Array<{ mode?: 'offline' | 'local'; network: boolean; expected: string }> = [
    { network: false, expected: 'timeout=not-applicable; remote-state=unknown; network probes disabled in offline/local mode' },
    { network: true, expected: 'timeout=not-applicable; remote-state=unknown; network probes disabled (policy block: network-probe-not-implemented)' },
    { mode: 'local', network: false, expected: 'timeout=5000ms; remote-state=unknown; network probes disabled' },
    { mode: 'local', network: true, expected: 'timeout=5000ms; remote-state=unknown; network probes disabled (policy block: network-probe-not-implemented)' }
  ];
  for (const c of cases) {
    const inputs: DoctorProbeInputs = {
      ...offlineBase(),
      ...(c.mode === 'local' ? createDoctorRealProbes(spy({ env: localEnv() }).deps) : {}),
      probeMode: c.mode,
      networkProbe: c.network
    };
    assert.equal(collectDoctorSnapshot(inputs).networkPolicy, c.expected);
  }
});

test('evidence chain: sanitize preserves evidenceDetail; invalid observedAt falls back to unavailable', () => {
  const validEvidence: DoctorEvidence = {
    source: 'node --version',
    observedAt: ISO,
    status: 'observed'
  };
  const validInputs: DoctorProbeInputs = {
    ...offlineBase(),
    node: { state: 'READY', detail: 'path=C:/node.exe; version=v1', evidenceDetail: validEvidence }
  };
  const validSnapshot = collectDoctorSnapshot(validInputs);
  const nodeState = validSnapshot.components.find((c) => c.name === 'node');
  assert.deepEqual(nodeState?.evidenceDetail, validEvidence);
  assert.match(renderDoctorSnapshot(validSnapshot), /component=node .* source=node --version observedAt=/);

  const invalidInputs: DoctorProbeInputs = {
    ...offlineBase(),
    node: {
      state: 'READY',
      detail: 'path=C:/node.exe; version=v1',
      evidenceDetail: { source: 'node --version', observedAt: 'not-an-iso', status: 'observed' }
    }
  };
  const rendered = renderDoctorSnapshot(collectDoctorSnapshot(invalidInputs));
  assert.match(rendered, /observedAt=unavailable status=unavailable/);
});

// Golden string captured from baseline HEAD (faffa59, before Phase 1) by
// rendering createLocalDoctorInputs({ PATH: '' }, 'vTEST', '/opt/node').
// A full-string comparison is required by spec §4.5 step 5: substring checks
// alone cannot detect a rendering regression.
const OFFLINE_GOLDEN = [
  'doctor: overall NOT_CONFIGURED',
  'manual-windows-gate: PENDING',
  'network-policy: timeout=not-applicable; remote-state=unknown; network probes disabled in offline/local mode',
  'compatibility=0 evidence rows; no version claimed supported without evidenceSource and testRecord',
  'compatibility-policy: A version is verified only with evidenceSource and an actual testRecord; no untested version is claimed supported.',
  'component=node state=READY detail=path=/opt/node; version=vTEST evidence=process.version and process.execPath next=none probe=ok',
  'component=npm state=NEEDS_USER_ACTION detail=npm path/version is not visible in this environment evidence=environment-only next=run doctor through npm so npm exposes its path and version probe=ok',
  'component=registry state=NEEDS_USER_ACTION detail=registry URL is not visible in this environment evidence=environment-only next=run doctor through npm or set npm_config_registry probe=ok',
  'component=npmLogin state=NEEDS_USER_ACTION detail=npm login state was not probed in offline/local mode evidence=candidate next=run an explicitly authorized npm login check probe=ok',
  'component=npmWhoami state=NEEDS_USER_ACTION detail=npm whoami was not probed in offline/local mode evidence=candidate next=run an explicitly authorized npm whoami check probe=ok',
  'component=keepassCli state=NOT_CONFIGURED detail=KeePassXC CLI path is not configured evidence=none next=configure an absolute KeePassXC CLI path probe=ok',
  'component=keepassGui state=NEEDS_USER_ACTION detail=KeePassXC GUI/database unlock state was not detected in offline/local mode evidence=candidate next=inspect GUI and database unlock state on the manual Windows gate probe=ok',
  'component=keepassDatabase state=NOT_CONFIGURED detail=KeePassXC database path is not configured evidence=none next=configure an absolute KeePassXC database path probe=ok',
  'component=browser state=NOT_CONFIGURED detail=browser engine is not configured evidence=none next=configure a browser engine probe=ok',
  'component=git state=NOT_CONFIGURED detail=Git context is not configured evidence=none next=verify local Git state on the manual Windows gate probe=ok',
  'component=passkeyMetadata state=NOT_CONFIGURED detail=Passkey metadata candidate was not detected evidence=none next=inspect Passkey metadata on the manual Windows gate probe=ok',
  'component=credentialChallenge state=NEEDS_USER_ACTION detail=credential is a candidate until a real npm WebAuthn challenge passes evidence=candidate next=run the separately authorized real challenge gate probe=ok',
  ''
].join('\n');

test('offline rendering stays byte-identical and has no probes section', () => {
  const rendered = renderDoctorSnapshot(collectDoctorSnapshot(
    createLocalDoctorInputs(env(), 'vTEST', '/opt/node')
  ));
  assert.equal(rendered, OFFLINE_GOLDEN);
  assert.ok(!rendered.includes('probes:'));
});

test('createDoctorInputs offline produces the same component states as createLocalDoctorInputs', () => {
  const s = spy({ env: env() });
  const combined = createDoctorInputs(s.deps);
  assert.deepEqual(
    DOCTOR_COMPONENT_NAMES.map((name) => combined[name]),
    DOCTOR_COMPONENT_NAMES.map((name) => offlineBase()[name])
  );
  assert.equal(combined.probeMode, 'offline');
  assert.equal(combined.networkProbe, false);
  assert.equal(s.execCalls(), 0);
  assert.equal(s.existsCalls(), 0);
});

test('status path under NETWORK_PROBE=1 carries BLOCKED credential but keeps overall/exit unchanged', () => {
  const offlineInputs = createDoctorInputs(spy({ env: env() }).deps);
  const inputs = createDoctorInputs(spy({ env: env({ NPM_PASSKEY_DOCTOR_NETWORK_PROBE: '1' }) }).deps);
  assert.equal(inputs.npmWhoami.state, 'BLOCKED_BY_POLICY');
  assert.equal(collectDoctorSnapshot(inputs).overallState, 'BLOCKED_BY_POLICY');

  // The status edge must surface the BLOCKED npmWhoami row; the other two
  // credential rows stay at their offline values.
  const statusInputs = createStatusOverviewInputs({ doctorInputs: inputs, at: ISO });
  const whoami = statusInputs.credentials.find((c) => c.name === 'npmWhoami');
  assert.ok(whoami, 'missing npmWhoami credential row');
  assert.equal(whoami.state, 'BLOCKED_BY_POLICY');
  assert.match(whoami.detail ?? '', /network-probe-not-implemented/);
  assert.ok(statusInputs.credentials.some((c) => c.name === 'npmLogin'));
  assert.ok(statusInputs.credentials.some((c) => c.name === 'credentialChallenge'));
  assert.equal(statusInputs.credentials.length, 3);

  // runStatusOverview only counts credentials for degradation, so the
  // BLOCKED row must not change the status report's overall or exit code.
  const readModel = {
    listAccountReferences: () => [],
    listRunIds: () => [],
    listTrustConfigs: () => [],
    getRun: () => undefined
  } as unknown as StatusOverviewReadModel;
  const offlineStatus = createStatusOverviewInputs({ doctorInputs: offlineInputs, at: ISO });
  const offlineResult = runStatusOverview({
    readModel,
    config: offlineStatus.config,
    credentials: offlineStatus.credentials
  });
  const blockedResult = runStatusOverview({
    readModel,
    config: statusInputs.config,
    credentials: statusInputs.credentials
  });
  assert.equal(offlineResult.ok, true);
  assert.equal(blockedResult.ok, true);
  if (offlineResult.ok && blockedResult.ok) {
    assert.equal(blockedResult.report.overall, offlineResult.report.overall);
    assert.equal(blockedResult.exitCode, offlineResult.exitCode);
  }
});

test('local rendering shows timeout=5000ms and a probes section', () => {
  const probes = createDoctorRealProbes(spy({
    env: localEnv({ KEEPASSXC_CLI_PATH: 'C:/tools/keepassxc-cli.exe' }),
    exists: () => true
  }).deps);
  const rendered = renderDoctorSnapshot(collectDoctorSnapshot({
    ...offlineBase(),
    ...probes,
    probeMode: 'local',
    networkProbe: false
  }));
  assert.ok(rendered.includes('network-policy: timeout=5000ms'));
  assert.ok(rendered.includes('probes:'));
  assert.match(rendered, /component=node .* status=observed/);
});
