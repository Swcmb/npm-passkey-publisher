// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  browserCandidates,
  createSystemBrowserPort,
  resolveBrowserExecutable
} from '../../src/browser-system-port.js';

const AUTH = 'https://www.npmjs.com/auth/cli/7ef0adb4-1a2a-4cd8-b39c-19c5b056224d';

test('win32 edge candidates prefer the Edge install layout', () => {
  const env = { PROGRAMFILES: 'C:\\Program Files' };
  const candidates = browserCandidates('edge', 'win32', env);
  assert.equal(candidates[0], 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe');
  assert.ok(candidates.every((path) => path.toLowerCase().includes('edge')));
  assert.ok(!candidates.some((path) => path.toLowerCase().includes('chrome')));
});

// Regression guard for the cross-platform path bug: on a POSIX host the old
// code used the host `join`, producing `C:\Program Files/Microsoft/Edge/...`
// (forward slashes) and failing on Linux CI. Candidate paths must use the
// separator of the TARGET platform, independent of the host they are computed
// on. Explicit separator assertions catch this on every host.
test('win32 candidates always use backslash separators regardless of host', () => {
  const env = { PROGRAMFILES: 'C:\\Program Files' };
  const candidates = browserCandidates('edge', 'win32', env);
  for (const candidate of candidates) {
    assert.ok(!candidate.includes('/'), `win32 candidate must not contain a forward slash: ${candidate}`);
    assert.ok(candidate.includes('\\'), `win32 candidate must use backslashes: ${candidate}`);
  }
});

test('posix candidates always use forward slashes', () => {
  for (const platform of ['linux', 'darwin'] as const) {
    const candidates = browserCandidates('edge', platform, { PATH: '/usr/bin:/opt' });
    for (const candidate of candidates) {
      assert.ok(!candidate.includes('\\'), `${platform} candidate must not contain a backslash: ${candidate}`);
    }
  }
});

test('win32 chrome candidates never include Edge', () => {
  const env = { PROGRAMFILES: 'C:\\Program Files' };
  const candidates = browserCandidates('chrome', 'win32', env);
  assert.ok(candidates.every((path) => path.toLowerCase().includes('chrome')));
});

test('no candidate is ever a bundled Chromium path', () => {
  for (const kind of ['edge', 'chrome'] as const) {
    for (const candidate of browserCandidates(kind, 'win32', { PROGRAMFILES: 'C:\\Program Files' })) {
      assert.doesNotMatch(candidate, /ms-playwright|chromium-[0-9]+|headless_shell/i);
    }
  }
});

test('resolveBrowserExecutable returns the first existing candidate only', () => {
  const env = { PROGRAMFILES: 'C:\\Program Files' };
  const all = browserCandidates('edge', 'win32', env);
  const picked = resolveBrowserExecutable('edge', 'win32', env, (path) => path === all[2]);
  assert.equal(picked, all[2]);
  assert.equal(resolveBrowserExecutable('edge', 'win32', env, () => false), undefined);
});

test('dispatch refuses a URL whose origin is not the expected npm origin', async () => {
  let launched = false;
  const port = createSystemBrowserPort({
    platform: 'win32',
    env: { PROGRAMFILES: 'C:\\Program Files' },
    exists: () => true,
    launch: async () => { launched = true; }
  });
  const result = await port.dispatch({ authUrl: 'https://evil.example/auth/cli/x', expectedOrigin: 'https://www.npmjs.com' });
  assert.equal(result.ok, false);
  assert.equal(launched, false);
  if (!result.ok) assert.match(result.reason, /origin/);
});

test('dispatch launches the resolved system Edge and labels real-service', async () => {
  const launched: Array<{ executable: string; url: string }> = [];
  const port = createSystemBrowserPort({
    browser: 'edge',
    platform: 'win32',
    env: { PROGRAMFILES: 'C:\\Program Files' },
    exists: (path) => path.toLowerCase().endsWith('msedge.exe'),
    launch: async (executable, url) => { launched.push({ executable, url }); }
  });
  const result = await port.dispatch({ authUrl: AUTH, expectedOrigin: 'https://www.npmjs.com' });
  assert.equal(result.ok, true);
  assert.equal(result.evidence, 'real-service');
  assert.equal(launched.length, 1);
  assert.equal(launched[0]?.url, AUTH);
  assert.match(launched[0]?.executable ?? '', /msedge\.exe$/i);
});

test('dispatch fails closed when no system browser exists', async () => {
  const port = createSystemBrowserPort({
    platform: 'win32',
    env: { PROGRAMFILES: 'C:\\Program Files' },
    exists: () => false,
    launch: async () => { throw new Error('must not be called'); }
  });
  const result = await port.dispatch({ authUrl: AUTH, expectedOrigin: 'https://www.npmjs.com' });
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.reason, /bundled Chromium is never used/);
});

test('a launcher failure is reported, never swallowed as success', async () => {
  const port = createSystemBrowserPort({
    executablePath: 'C:\\fake\\msedge.exe',
    launch: async () => { throw new Error('spawn ENOENT'); }
  });
  const result = await port.dispatch({ authUrl: AUTH, expectedOrigin: 'https://www.npmjs.com' });
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.reason, /spawn ENOENT/);
});