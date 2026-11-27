// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkLicense } from '../../scripts/check-license.js';

test('checkLicense reports a hand-written source file missing its SPDX notice', () => {
  const problems = checkLicense({
    files: ['LICENSE', 'src/example.ts'],
    readFile: (path) => path === 'LICENSE' ? 'GNU GENERAL PUBLIC LICENSE' : 'export const value = 1;\n'
  });

  assert.deepEqual(problems, [
    'src/example.ts: missing SPDX-License-Identifier: GPL-3.0-or-later'
  ]);
});

test('checkLicense passes when LICENSE and all source notices are present', () => {
  const problems = checkLicense({
    files: ['LICENSE', 'src/example.ts'],
    readFile: (path) => path === 'LICENSE'
      ? 'GNU GENERAL PUBLIC LICENSE'
      : '// SPDX-License-Identifier: GPL-3.0-or-later\n'
  });

  assert.deepEqual(problems, []);
});

test('checkLicense does not require SPDX notice in JSON config files', () => {
  const problems = checkLicense({
    files: ['LICENSE', 'package.json', 'tsconfig.json'],
    readFile: (path) => path === 'LICENSE'
      ? 'GNU GENERAL PUBLIC LICENSE'
      : '{"license":"GPL-3.0-or-later"}\n'
  });

  assert.deepEqual(problems, []);
});

test('checkLicense reports a missing LICENSE file', () => {
  const problems = checkLicense({
    files: ['src/example.ts'],
    readFile: () => '// SPDX-License-Identifier: GPL-3.0-or-later\n'
  });

  assert.deepEqual(problems, ['LICENSE: missing']);
});