// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Unit + gate tests for the system-browser detection helper (P0 CI baseline).
 * The helper never launches a browser and never returns bundled Chromium.
 * These tests inject env + installRoots + exists + platform so they are
 * fully host-independent and pass identically on win32/linux/darwin runners.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import {
  detectSystemBrowser,
  type SystemBrowserDeps,
  type SystemBrowserDetection
} from '../../test/integration/system-browser.js';

const ROOT_A = 'C:/synthetic/browser-root-a';
const ROOT_B = 'C:/synthetic/browser-root-b';

function env(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { PATH: '', ...overrides };
}

/**
 * Fully host-independent deps. Defaults to a synthetic win32 layout so the
 * exists token assertions are deterministic regardless of the runner OS.
 */
function deps(
  exists: (p: string) => boolean,
  options: {
    installRoots?: readonly string[];
    platform?: NodeJS.Platform;
  } = {}
): SystemBrowserDeps {
  return {
    exists,
    installRoots: options.installRoots ?? [],
    platform: options.platform ?? 'win32'
  };
}

/**
 * exists() that reports a candidate present only if it contains one of the
 * tokens, and counts how many times it was consulted (guards against no-op tests).
 */
function existsFactory(tokens: readonly string[]): {
  exists: (p: string) => boolean;
  callCount: () => number;
} {
  const lowered = tokens.map((t) => t.toLowerCase());
  let calls = 0;
  return {
    exists: (p) => {
      calls++;
      return lowered.some((t) => p.toLowerCase().includes(t));
    },
    callCount: () => calls
  };
}

function assertSkip(d: SystemBrowserDetection, reason: string): void {
  assert.equal(d.channel, undefined);
  assert.equal(d.skipReason, reason);
  assert.ok(!JSON.stringify(d).includes('chromium'));
  assert.ok(!JSON.stringify(d).includes('chromium-1255'));
}

function assertChannel(d: SystemBrowserDetection, channel: 'msedge' | 'chrome'): void {
  assert.equal(d.channel, channel);
  assert.equal(d.skipReason, undefined);
  assert.ok(!JSON.stringify(d).includes('chromium'));
}

test('detectSystemBrowser: msedge wins over chrome when both are present', () => {
  const probe = existsFactory(['msedge', 'chrome']);
  const d = detectSystemBrowser(env({ PATH: ROOT_A }), deps(probe.exists));
  assertChannel(d, 'msedge');
  assert.ok(probe.callCount() > 0, 'exists must actually be consulted');
});

test('detectSystemBrowser: chrome only resolves to chrome', () => {
  const probe = existsFactory(['chrome']);
  const d = detectSystemBrowser(env({ PATH: ROOT_B }), deps(probe.exists));
  assertChannel(d, 'chrome');
  assert.ok(probe.callCount() > 0);
});

test('detectSystemBrowser: no browser found fails closed with NO_SYSTEM_BROWSER', () => {
  const probe = existsFactory([]);
  // Provide a real candidate root so exists is actually exercised, not a no-op.
  const d = detectSystemBrowser(env(), deps(probe.exists, { installRoots: [ROOT_A] }));
  assertSkip(d, 'NO_SYSTEM_BROWSER');
  assert.ok(probe.callCount() > 0, 'exists must actually be consulted');
});

test('detectSystemBrowser: EXPLICIT_SKIP wins even when a channel override is set', () => {
  const probe = existsFactory(['msedge', 'chrome']);
  const d = detectSystemBrowser(
    env({ NPM_PASSKEY_SKIP_REAL_BROWSER: '1', NPM_PASSKEY_REAL_BROWSER_CHANNEL: 'chrome' }),
    deps(probe.exists, { installRoots: [ROOT_A] })
  );
  assertSkip(d, 'EXPLICIT_SKIP');
  assert.equal(probe.callCount(), 0, 'EXPLICIT_SKIP short-circuits before any existence check');
});

test('detectSystemBrowser: invalid channel override is rejected without launching', () => {
  const probe = existsFactory(['msedge']);
  const d = detectSystemBrowser(
    env({ NPM_PASSKEY_REAL_BROWSER_CHANNEL: 'chromium' }),
    deps(probe.exists, { installRoots: [ROOT_A] })
  );
  assertSkip(d, 'INVALID_CHANNEL_OVERRIDE');
  assert.equal(probe.callCount(), 0, 'invalid override short-circuits before any existence check');
});

test('detectSystemBrowser: valid override still verifies browser existence', () => {
  // Override asks for chrome, but only msedge is present -> must fail closed.
  // installRoots is non-empty so exists IS consulted (this test is not a no-op).
  const probe = existsFactory(['msedge']);
  const d = detectSystemBrowser(
    env({ NPM_PASSKEY_REAL_BROWSER_CHANNEL: 'chrome' }),
    deps(probe.exists, { installRoots: [ROOT_A] })
  );
  assertSkip(d, 'NO_SYSTEM_BROWSER');
  assert.ok(probe.callCount() > 0, 'a valid override must still check existence');
});

test('detectSystemBrowser: valid override with matching browser resolves', () => {
  const probe = existsFactory(['chrome']);
  const d = detectSystemBrowser(
    env({ NPM_PASSKEY_REAL_BROWSER_CHANNEL: 'chrome' }),
    deps(probe.exists, { installRoots: [ROOT_B] })
  );
  assertChannel(d, 'chrome');
  assert.ok(probe.callCount() > 0);
});

test('detectSystemBrowser: linux candidates use microsoft-edge/google-chrome names', () => {
  const probe = existsFactory(['microsoft-edge']);
  const d = detectSystemBrowser(
    env({ PATH: '/usr/bin' }),
    deps(probe.exists, { platform: 'linux' })
  );
  assertChannel(d, 'msedge');
  assert.ok(probe.callCount() > 0);
});

test('detectSystemBrowser: darwin candidates use .app bundle paths', () => {
  const probe = existsFactory(['Google Chrome.app/Contents/MacOS/Google Chrome']);
  const d = detectSystemBrowser(
    env({ PATH: '/Applications' }),
    deps(probe.exists, { platform: 'darwin' })
  );
  assertChannel(d, 'chrome');
  assert.ok(probe.callCount() > 0);
});

test('detectSystemBrowser: no result contains a bundled chromium path', () => {
  const cases: SystemBrowserDetection[] = [
    detectSystemBrowser(env(), deps(existsFactory([]).exists, { installRoots: [ROOT_A] })),
    detectSystemBrowser(
      env({ NPM_PASSKEY_REAL_BROWSER_CHANNEL: 'chromium' }),
      deps(existsFactory([]).exists)
    ),
    detectSystemBrowser(env({ NPM_PASSKEY_SKIP_REAL_BROWSER: '1' }), deps(existsFactory([]).exists))
  ];
  for (const d of cases) {
    assert.ok(!JSON.stringify(d).includes('chromium-1255'));
    assert.ok(d.channel === undefined || d.channel === 'msedge' || d.channel === 'chrome');
  }
});

test('CI gate: integration child with EXPLICIT_SKIP reports skip and exits 0', () => {
  const file = resolve('test/integration/webauthn-playwright-real.integration.test.ts');
  // Strip node:test runner-injected env so the child is a clean standalone run.
  const childEnv: NodeJS.ProcessEnv = { ...process.env, NPM_PASSKEY_SKIP_REAL_BROWSER: '1' };
  childEnv.NODE_TEST_CONTEXT = undefined;
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--test', file],
    {
      cwd: resolve('.'),
      encoding: 'utf8',
      env: childEnv
    }
  );
  const combined = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  assert.equal(result.status, 0, combined);
  // node:test prints the skip reason as a TAP annotation: "# EXPLICIT_SKIP".
  assert.match(combined, /EXPLICIT_SKIP/);
  assert.match(combined, /skipped 2/);
});
