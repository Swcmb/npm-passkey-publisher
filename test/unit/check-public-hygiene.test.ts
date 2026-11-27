// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkPublicHygiene } from '../../scripts/check-public-hygiene.js';

test('checkPublicHygiene rejects a forbidden local file', () => {
  const problems = checkPublicHygiene(['src/index.ts', 'rules/coding.md']);

  assert.deepEqual(problems, ['rules/coding.md: forbidden public-hygiene pattern']);
});

test('checkPublicHygiene accepts an explicit public file allowlist', () => {
  const problems = checkPublicHygiene([
    'LICENSE',
    'README.md',
    'docs/source-notice-template.txt',
    'src/cli.ts'
  ]);

  assert.deepEqual(problems, []);
});