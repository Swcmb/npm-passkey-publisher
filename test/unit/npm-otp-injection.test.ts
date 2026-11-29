// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  OTP_SAB_LAYOUT,
  defaultOtpPromptDetector,
  scrubCode
} from '../../src/npm-otp-injection.js';

test('OTP_SAB_LAYOUT exposes one shared source of truth for offsets', () => {
  assert.equal(OTP_SAB_LAYOUT.headerFields, 8);
  assert.equal(OTP_SAB_LAYOUT.headerBytes, 32);
  assert.equal(OTP_SAB_LAYOUT.outputOffset, 32);
  assert.equal(OTP_SAB_LAYOUT.outputBytes, 1024 * 1024);
  assert.equal(OTP_SAB_LAYOUT.codeOffset, 32 + 1024 * 1024);
  assert.equal(OTP_SAB_LAYOUT.codeBytes, 64);
  assert.equal(OTP_SAB_LAYOUT.meta.META_STATUS, 0);
  assert.equal(OTP_SAB_LAYOUT.meta.META_EXIT, 1);
  assert.equal(OTP_SAB_LAYOUT.meta.META_LEN, 2);
  assert.equal(OTP_SAB_LAYOUT.meta.META_OTP_SEEN, 3);
  assert.equal(OTP_SAB_LAYOUT.meta.META_CODE_READY, 4);
  assert.equal(OTP_SAB_LAYOUT.meta.META_CODE_LEN, 5);
  assert.equal(OTP_SAB_LAYOUT.meta.META_INJECTED, 6);
  assert.equal(OTP_SAB_LAYOUT.meta.META_RESERVED, 7);
});

test('OTP_SAB_LAYOUT fields address disjoint SAB regions', () => {
  const buffer = new SharedArrayBuffer(
    OTP_SAB_LAYOUT.codeOffset + OTP_SAB_LAYOUT.codeBytes
  );
  const meta = new Int32Array(buffer, 0, OTP_SAB_LAYOUT.headerFields);
  const out = new Uint8Array(buffer, OTP_SAB_LAYOUT.outputOffset, OTP_SAB_LAYOUT.outputBytes);
  const code = new Uint8Array(buffer, OTP_SAB_LAYOUT.codeOffset, OTP_SAB_LAYOUT.codeBytes);

  Atomics.store(meta, OTP_SAB_LAYOUT.meta.META_OTP_SEEN, 1);
  out[0] = 65; // 'A'
  code[0] = 49; // '1'

  assert.equal(Atomics.load(meta, OTP_SAB_LAYOUT.meta.META_OTP_SEEN), 1);
  assert.equal(out[0], 65);
  assert.equal(code[0], 49);
  assert.equal(buffer.byteLength, OTP_SAB_LAYOUT.codeOffset + OTP_SAB_LAYOUT.codeBytes);
});

test('default detector matches conservative OTP prompt phrases', () => {
  const positives = [
    'One-time password: ',
    'Enter one time password',
    'verification code:',
    'Authenticator code required',
    '2FA code: ',
    'otp code',
    'Enter OTP to continue',
    'OTP password'
  ];
  for (const value of positives) {
    assert.equal(defaultOtpPromptDetector(value), true, `expected prompt: ${value}`);
  }
});

test('default detector does not match bare otp or unrelated output', () => {
  const negatives = [
    '',
    'npm publish ok',
    'otp mentioned here',
    'the otp feature is enabled',
    'published package version 1.2.3'
  ];
  for (const value of negatives) {
    assert.equal(defaultOtpPromptDetector(value), false, `expected non-prompt: ${value}`);
  }
});

test('scrubCode removes the exact injected code from echoed output', () => {
  assert.equal(scrubCode('Please enter code 123456 now', '123456'), 'Please enter code [REDACTED] now');
  assert.equal(scrubCode('123456\nconfirm 123456', '123456'), '[REDACTED]\nconfirm [REDACTED]');
});

test('scrubCode leaves output unchanged when the code is absent or empty', () => {
  assert.equal(scrubCode('no code here', '123456'), 'no code here');
  assert.equal(scrubCode('anything', ''), 'anything');
});
