// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { containsSecret, redact } from '../../src/redact.js';

test('redact removes each high-signal secret sentinel from emitted text', () => {
  const input = [
    'OPENAI',
    'GITHUB',
    'GOOGLE',
    'AWS',
    'SLACK',
    'JWT',
    'sk-ant-abc123',
    'ghp_abc123',
    'github_pat_abc123',
    'AIzaSyD-abc123',
    'AKIAIOSFODNN7EXAMPLE',
    'xoxb-123-456',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature'
  ].join('|');

  const output = redact(input);

  assert.equal(output, [
    'OPENAI',
    'GITHUB',
    'GOOGLE',
    'AWS',
    'SLACK',
    'JWT',
    '[REDACTED]',
    '[REDACTED]',
    '[REDACTED]',
    '[REDACTED]',
    '[REDACTED]',
    '[REDACTED]',
    '[REDACTED]'
  ].join('|'));
});

test('containsSecret detects the shared high-signal sentinels', () => {
  const sentinels = [
    'sk-ant-abc123',
    'ghp_abc123',
    'github_pat_abc123',
    'AIzaSyD-abc123',
    'AKIAIOSFODNN7EXAMPLE',
    'xoxb-123-456',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature'
  ];

  for (const sentinel of sentinels) {
    assert.equal(containsSecret(sentinel), true, sentinel);
  }
  assert.equal(containsSecret('npm-passkey-publisher/config.json'), false);
});

test('redact removes bare secret prefixes', () => {
  const input = ['sk-', 'ghp_', 'github_pat_', 'AIza', 'AKIA', 'xoxb-', 'xoxp-'].join('|');

  const output = redact(input);

  assert.equal(output, Array(7).fill('[REDACTED]').join('|'));
  for (const sentinel of ['sk-', 'ghp_', 'github_pat_', 'AIza', 'AKIA', 'xoxb-', 'xoxp-']) {
    assert.ok(!output.includes(sentinel));
  }
});
