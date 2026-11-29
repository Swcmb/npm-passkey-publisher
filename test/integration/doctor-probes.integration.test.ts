// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Opt-in integration gate P1-doctor-probe-local.
 *
 * Default: skipped. No process runs and the gate reports
 * `# NPM_PASSKEY_REAL_DOCTOR_PROBES` so hosted CI stays deterministic.
 *
 * Opt-in (NPM_PASSKEY_REAL_DOCTOR_PROBES=1): bounded version probes run against
 * the real local host. Evidence is Integration-tested (real local host) ONLY —
 * it is never Real-service verified, and no registry identity or npm challenge
 * is contacted.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createDoctorRealProbes } from '../../src/doctor-probes.js';
import { DOCTOR_STATES, type DoctorProbeResult } from '../../src/doctor.js';

const OPT_IN = process.env.NPM_PASSKEY_REAL_DOCTOR_PROBES === '1';
const SKIP_REASON = 'NPM_PASSKEY_REAL_DOCTOR_PROBES not set; real local version probes skipped';

function versionOf(result: DoctorProbeResult | undefined): string | undefined {
  const match = result?.detail.match(/version=(.+)$/);
  return match?.[1];
}

test(
  'P1-doctor-probe-local: bounded real local version probes',
  { skip: OPT_IN ? false : SKIP_REASON },
  (t: TestContext) => {
    const probes = createDoctorRealProbes({
      env: { ...process.env, NPM_PASSKEY_DOCTOR_PROBE_MODE: 'local' }
    });

    for (const name of ['node', 'npm', 'git'] as const) {
      const result = probes[name];
      assert.ok(result, `missing real probe: ${name}`);
      assert.equal(result.state, 'READY', `${name} probe was not READY: ${result.detail}`);
      assert.ok(DOCTOR_STATES.includes(result.state));
      assert.match(result.detail, /^path=.+; version=.+$/);
      assert.ok(result.evidenceDetail);
      assert.ok(['observed', 'candidate'].includes(result.evidenceDetail.status));
      assert.match(result.evidenceDetail.observedAt, /^\d{4}-\d{2}-\d{2}T/);
      assert.ok(versionOf(result), `${name} version missing`);
    }

    const serialized = JSON.stringify(probes);
    assert.ok(!serialized.includes('chromium'));
    assert.ok(!serialized.includes('ghp_'));
    assert.ok(!serialized.includes('npm_'));

    const measured = {
      node: versionOf(probes.node),
      npm: versionOf(probes.npm),
      git: versionOf(probes.git),
      browser: versionOf(probes.browser),
      keepassCli: versionOf(probes.keepassCli)
    };

    const evidence = {
      gateId: 'P1-doctor-probe-local',
      status: 'PASS',
      evidenceSource: 'integration-tested-real-local-host',
      evidenceLabel: 'Integration-tested (real local host); NOT Real-service verified',
      observedAt: new Date().toISOString(),
      version: `node=${measured.node}; npm=${measured.npm}`,
      verificationCommand: 'NPM_PASSKEY_REAL_DOCTOR_PROBES=1 npm run test:integration -- test/integration/doctor-probes.integration.test.ts',
      exitCodeMapping: '0=PASS (bounded version probes completed); 1=FAIL (probe failed or timed out); 3=BLOCKED_BY_POLICY (policy switch, zero probes)',
      blocks: 'Real npm challenge / KeePassXC passkey read / Registry writes stay PENDING until their own authorized gates pass',
      timeoutMs: 5000,
      measured
    };
    t.diagnostic(`P1_DOCTOR_PROBE_LOCAL_EVIDENCE=${JSON.stringify(evidence)}`);
  }
);
