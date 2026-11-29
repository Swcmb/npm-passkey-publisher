// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Security invariants for the opt-in Doctor real probes: secrets from the
 * parent environment never reach child env or rendered evidence; child env is
 * allowlist-only; timeouts fail closed with no raw exception text echoed.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import childProcess from 'node:child_process';
import {
  createDoctorRealProbes,
  type DoctorProbeDeps
} from '../../src/doctor-probes.js';
import {
  collectDoctorSnapshot,
  renderDoctorSnapshot,
  type DoctorProbeInputs
} from '../../src/doctor.js';
import { createLocalDoctorInputs } from '../../src/doctor-edge.js';

const NOW = new Date('2026-11-29T12:00:00.000Z');
const SECRETS = [
  'ghp_secretToken123',
  'npm_ABCDEFGHsecret1234567890',
  'myMasterPassword!2024',
  '-----BEGIN PRIVATE KEY-----'
];

const CHILD_ENV_ALLOWLIST = [
  'PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
  'TMPDIR', 'TEMP', 'TMP', 'TERM', 'CI', 'GITHUB_ACTIONS', 'RUNNER_TEMP',
  'SYSTEMROOT', 'COMSPEC'
];

interface CapturedCall {
  file: string;
  argv: readonly string[];
  options: Record<string, unknown>;
}

function withExecSpy<T>(
  body: (captured: CapturedCall[]) => T
): T {
  const captured: CapturedCall[] = [];
  const original = childProcess.execFileSync;
  childProcess.execFileSync = ((file: string, argv: readonly string[], options: Record<string, unknown>) => {
    captured.push({ file, argv, options });
    return 'v1.2.3';
  }) as typeof childProcess.execFileSync;
  try {
    return body(captured);
  } finally {
    childProcess.execFileSync = original;
  }
}

function offlineBase(): DoctorProbeInputs {
  return createLocalDoctorInputs();
}

function baseDeps(overrides: Partial<DoctorProbeDeps> = {}): DoctorProbeDeps {
  return {
    env: {
      PATH: 'C:/tools',
      COMSPEC: 'C:/Windows/System32/cmd.exe',
      LOCALAPPDATA: 'C:/Users/dev/AppData/Local',
      KEEPASSXC_CLI_PATH: 'C:/tools/keepassxc-cli.exe',
      NPM_PASSKEY_DOCTOR_PROBE_MODE: 'local',
      NPM_CONFIG_TOKEN: SECRETS[0],
      NPM_PASSWORD: SECRETS[1],
      KEEPASS_PASSWORD: SECRETS[2],
      PRIVATE_KEY: SECRETS[3]
    },
    exec: () => 'v1.2.3',
    exists: () => true,
    now: () => NOW,
    platform: 'win32',
    nodePath: 'C:/tools/node.exe',
    npmPath: 'C:/tools/npm-cli.js',
    ...overrides
  };
}

test('rendered evidence never contains secret values from the parent env', () => {
  const probes = createDoctorRealProbes(baseDeps());
  const rendered = renderDoctorSnapshot(collectDoctorSnapshot({
    ...offlineBase(),
    ...probes,
    probeMode: 'local',
    networkProbe: false
  }));
  for (const secret of SECRETS) {
    assert.equal(rendered.includes(secret), false, `secret leaked into rendering: ${secret}`);
  }
});

test('child env is allowlist-only and never carries secret-pattern values', () => {
  withExecSpy((captured) => {
    // Exercise the real default exec closure while capturing its options; the
    // underlying execFileSync is spied, so no process actually runs.
    createDoctorRealProbes(baseDeps({ exec: undefined }));
    assert.ok(captured.length >= 5, 'expected at least five version probes');
    const allowed = new Set(CHILD_ENV_ALLOWLIST);
    for (const call of captured) {
      const childEnv = call.options.env as NodeJS.ProcessEnv | undefined;
      assert.ok(childEnv, 'probe child env missing');
      for (const key of Object.keys(childEnv)) {
        assert.ok(allowed.has(key), `non-allowlisted env key reached child: ${key}`);
      }
      for (const secret of SECRETS) {
        assert.ok(!Object.values(childEnv).includes(secret), `secret reached child env: ${secret}`);
      }
    }
  });
});

test('timeout fail-closed: probeFailed true, fixed reason, no raw exception text', () => {
  const probes = createDoctorRealProbes(baseDeps({
    exec: () => {
      throw new Error('ETIMEDOUT at C:/Users/dev/secret/path with token ghp_secretToken123');
    }
  }));
  for (const name of ['node', 'npm', 'keepassCli', 'browser', 'git'] as const) {
    const result = probes[name];
    assert.ok(result, `missing probe for ${name}`);
    assert.equal(result.state, 'NOT_CONFIGURED');
    assert.equal(result.probeFailed, true);
    assert.equal(result.evidenceDetail?.status, 'unavailable');
    assert.ok(!JSON.stringify(result).includes('ghp_secretToken123'));
    assert.ok(!(result.detail ?? '').includes('ETIMEDOUT'));
    assert.ok(!(result.detail ?? '').includes('secret/path'));
  }
});
