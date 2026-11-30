// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Contract boundary for the opt-in Doctor real probes. The default CLI path
 * must remain hermetic: no side-effect literals in the protected files and no
 * injected exec/exists call on the offline factory path.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDoctorInputs } from '../../src/doctor-edge.js';

function read(relative: string): string {
  return readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
}

test('protected files contain no side-effect literals', () => {
  const source = [
    read('../../src/cli.ts'),
    read('../../src/commands.ts'),
    read('../../src/doctor-edge.ts')
  ].join('\n');
  for (const forbidden of ['spawn(', 'execFile(', 'browser.open(', 'fetch(']) {
    assert.ok(!source.includes(forbidden), `forbidden side-effect literal: ${forbidden}`);
  }
});

test('offline createDoctorInputs calls neither injected exec nor exists', () => {
  let execCalls = 0;
  let existsCalls = 0;
  const inputs = createDoctorInputs({
    env: { PATH: '' },
    exec: () => {
      execCalls++;
      return 'v1.2.3';
    },
    exists: () => {
      existsCalls++;
      return false;
    },
    now: () => new Date('2026-11-29T12:00:00.000Z'),
    platform: 'linux'
  });
  assert.equal(inputs.probeMode, 'offline');
  assert.equal(inputs.networkProbe, false);
  assert.equal(execCalls, 0);
  assert.equal(existsCalls, 0);
});
