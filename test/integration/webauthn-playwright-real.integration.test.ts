// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Integration-tested: REAL system-installed Chrome/Edge + REAL Playwright Credentials API.
 *
 * What is real here: a system-installed Chrome or Edge browser (no bundled
 * Chromium), the Playwright virtual WebAuthn authenticator, the
 * navigator.credentials.get() ceremony and the ECDSA P-256 signature, verified
 * with node:crypto against the seeded public key.
 *
 * What is deliberately faked: the relying-party HTML page is served through
 * page.route() so the test is offline and deterministic. No real npm WebAuthn
 * challenge, doneUrl polling, KeePassXC passkey read or registry write occurs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  verify as cryptoVerify,
  type KeyObject
} from 'node:crypto';
import type { Page } from 'playwright';
import {
  runHeadlessCeremony,
  type PlaywrightCredentialSeed
} from '../../src/webauthn-headless-poc.js';
import { createRealPlaywrightBrowserFactory } from '../../src/webauthn-playwright-real.js';
import { detectSystemBrowser } from './system-browser.js';

const AUTH_URL = 'https://www.npmjs.com/auth';

// P0 CI baseline: hermetic gate. On a hosted runner CI sets
// NPM_PASSKEY_SKIP_REAL_BROWSER=1 so no real browser ceremony runs. On a host with a
// system-installed Edge/Chrome the two real-browser tests still execute. The channel
// and skip reason are derived from detection; no bundled Chromium is ever used.
const DETECTION = detectSystemBrowser();
const BROWSER_CHANNEL = DETECTION.channel;
const BROWSER_SKIP = DETECTION.skipReason;
const BROWSER_LABEL = BROWSER_CHANNEL ?? 'no-system-browser';

interface AssertionResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly credentialId?: string;
  readonly signature?: string;
  readonly authenticatorData?: string;
  readonly clientDataJSON?: string;
  readonly userHandle?: string | null;
}

type PageState = { __result?: AssertionResult };

interface Material {
  readonly seed: PlaywrightCredentialSeed;
  readonly pkcs8Pem: string;
  readonly publicKeyDer: Buffer;
}

function toPem(label: string, der: Buffer): string {
  const lines = der.toString('base64').match(/.{1,64}/g);
  if (!lines) throw new Error('empty DER');
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----`;
}

function makeMaterial(): Material {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const privateDer = pair.privateKey.export({ type: 'pkcs8', format: 'der' });
  const publicDer = pair.publicKey.export({ type: 'spki', format: 'der' });
  return {
    seed: {
      rpId: 'www.npmjs.com',
      id: randomBytes(16).toString('base64url'),
      privateKey: privateDer.toString('base64url'),
      publicKey: publicDer.toString('base64url'),
      userHandle: randomBytes(16).toString('base64url'),
      signCount: 0
    },
    pkcs8Pem: toPem('PRIVATE KEY', privateDer),
    publicKeyDer: publicDer
  };
}

function buildRelyingPartyPage(challengeBase64Url: string, credentialId: string): string {
  return [
    '<!doctype html><html><body><script>',
    '(async () => {',
    '  const fromB64u = (s) => {',
    '    const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));',
    '    return Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad), c => c.charCodeAt(0));',
    '  };',
    '  const toB64u = (buf) => {',
    '    const u = new Uint8Array(buf);',
    '    let s = "";',
    '    for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);',
    '    return btoa(s).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");',
    '  };',
    '  try {',
    `    const challenge = fromB64u("${challengeBase64Url}");`,
    `    const credId = fromB64u("${credentialId}");`,
    '    const assertion = await navigator.credentials.get({',
    '      publicKey: {',
    '        challenge: challenge,',
    '        rpId: "www.npmjs.com",',
    '        allowCredentials: [{ type: "public-key", id: credId }],',
    '        userVerification: "preferred"',
    '      }',
    '    });',
    '    if (!assertion) { globalThis.__result = { ok: false, error: "no assertion" }; return; }',
    '    globalThis.__result = {',
    '      ok: true,',
    '      credentialId: toB64u(assertion.rawId),',
    '      signature: toB64u(assertion.response.signature),',
    '      authenticatorData: toB64u(assertion.response.authenticatorData),',
    '      clientDataJSON: toB64u(assertion.response.clientDataJSON),',
    '      userHandle: assertion.response.userHandle ? toB64u(assertion.response.userHandle) : null',
    '    };',
    '    console.log("WEBAUTHN_ASSERTION:" + JSON.stringify(globalThis.__result));',
    '  } catch (e) { globalThis.__result = { ok: false, error: String(e) }; console.log("WEBAUTHN_ASSERTION:" + JSON.stringify(globalThis.__result)); }',
    '})();',
    '</script></body></html>'
  ].join('\n');
}

async function readAssertion(page: Page): Promise<AssertionResult> {
  await page.waitForFunction(
    () => (globalThis as unknown as PageState).__result !== undefined,
    undefined,
    { timeout: 15_000 }
  );
  const result = await page.evaluate(
    () => (globalThis as unknown as PageState).__result
  ) as AssertionResult | undefined;
  assert.ok(result, 'page did not publish an assertion result');
  return result;
}

function verifyAssertion(
  result: AssertionResult,
  material: Material,
  challengeBase64Url: string
): void {
  assert.equal(result.ok, true, result.error ?? 'assertion failed in page');
  assert.equal(result.credentialId, material.seed.id);

  const clientData = Buffer.from(result.clientDataJSON ?? '', 'base64url');
  const authenticatorData = Buffer.from(result.authenticatorData ?? '', 'base64url');
  const signature = Buffer.from(result.signature ?? '', 'base64url');
  assert.ok(clientData.length > 0);
  assert.ok(authenticatorData.length >= 37);
  assert.ok(signature.length > 0);

  const clientDataHash = createHash('sha256').update(clientData).digest();
  const signedData = Buffer.concat([authenticatorData, clientDataHash]);
  const publicKey: KeyObject = createPublicKey({
    key: material.publicKeyDer,
    format: 'der',
    type: 'spki'
  });
  assert.equal(
    cryptoVerify('sha256', signedData, publicKey as KeyObject, signature),
    true,
    'ECDSA signature did not verify against the seeded public key'
  );

  const rpIdHash = createHash('sha256').update('www.npmjs.com').digest();
  assert.equal(authenticatorData.subarray(0, 32).equals(rpIdHash), true);

  const parsed = JSON.parse(clientData.toString('utf8')) as {
    readonly challenge: string;
    readonly origin: string;
    readonly type: string;
  };
  assert.equal(parsed.challenge, challengeBase64Url);
  assert.equal(parsed.origin, 'https://www.npmjs.com');
  assert.equal(parsed.type, 'webauthn.get');
}

async function routePage(page: Page, html: string): Promise<void> {
  await page.route(AUTH_URL, (route) => route.fulfill({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: html
  }));
}

test(`Integration-tested: real ${BROWSER_LABEL} + real Credentials API yield a verifiable WebAuthn assertion`, { skip: BROWSER_SKIP }, async () => {
  const material = makeMaterial();
  const challengeBase64Url = randomBytes(32).toString('base64url');
  const html = buildRelyingPartyPage(challengeBase64Url, material.seed.id);
  let page: Page | undefined;
  const factory = createRealPlaywrightBrowserFactory({
    channel: BROWSER_CHANNEL,
    onPage: async (p) => {
      page = p;
      await routePage(p, html);
    }
  });
  const session = factory.create({ headless: true, isolated: true });
  try {
    await session.seedCredential(material.seed.rpId, material.seed);
    await session.installAuthenticator();
    await session.navigate(AUTH_URL);
    assert.ok(page, 'factory did not create a page');
    verifyAssertion(await readAssertion(page), material, challengeBase64Url);
  } finally {
    await session.close();
  }
});

test(`Integration-tested: runHeadlessCeremony with the real ${BROWSER_LABEL} factory reaches contract-passed`, { skip: BROWSER_SKIP }, async () => {
  const material = makeMaterial();
  const challengeBase64Url = randomBytes(32).toString('base64url');
  const html = buildRelyingPartyPage(challengeBase64Url, material.seed.id);
  let captured: AssertionResult | undefined;
  const factory = createRealPlaywrightBrowserFactory({
    channel: BROWSER_CHANNEL,
    onPage: async (p) => {
      await routePage(p, html);
    },
    // The ceremony closes the session right after navigate() returns, so wait
    // for the page's async WebAuthn ceremony to finish before that happens.
    afterNavigate: async (p) => {
      captured = await readAssertion(p);
    },
    navigationTimeoutMs: 30_000
  });
  const result = await runHeadlessCeremony(
    {
      challenge: {
        authUrl: AUTH_URL,
        doneUrl: 'https://registry.npmjs.org/-/v1/login/done/abc'
      },
      credential: {
        rpId: 'www.npmjs.com',
        credentialId: material.seed.id,
        privateKeyPem: material.pkcs8Pem,
        userHandle: material.seed.userHandle,
        signCount: 0
      },
      issuedAt: new Date().toISOString()
    },
    {
      now: () => Date.now(),
      browserFactory: factory,
      manualConfirm: { async confirm() { return true; } },
      seenChallenges: { has() { return false; }, add() {} }
    }
  );
  assert.equal(result.decision, 'contract-passed');
  assert.equal(result.exitCode, 0);
  assert.equal(result.gateEvaluated, true);
  assert.ok(captured, 'ceremony page did not emit an assertion result');
  verifyAssertion(captured, material, challengeBase64Url);
});
