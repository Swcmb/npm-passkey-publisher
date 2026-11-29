// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/** The CI workflow is the executable form of the full local gate; keep it complete. */

function workflow(): string {
  return readFileSync('.github/workflows/ci.yml', 'utf8');
}

test('CI runs the full local gate', () => {
  const yaml = workflow();
  for (const cmd of [
    'npm run lint',
    'npm run typecheck',
    'npm run test:unit',
    'npm run test:contract',
    'npm run test:integration',
    'npm run test:security',
    'npm run test:webauthn:contract',
    'npm run test:phase-gates',
    'npm run test:e2e',
    'npm run check:license',
    'npm run check:public-hygiene'
  ]) {
    assert.ok(yaml.includes(cmd), `missing ${cmd}`);
  }
});

test('CI targets both supported OSes with the pinned Node version', () => {
  const yaml = workflow();
  assert.ok(yaml.includes('ubuntu-latest'), 'missing ubuntu-latest');
  assert.ok(yaml.includes('windows-latest'), 'missing windows-latest');
  assert.ok(yaml.includes("node-version: '24.22.2'"), 'missing pinned Node version');
});
