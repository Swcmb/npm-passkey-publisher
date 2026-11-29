// SPDX-License-Identifier: GPL-3.0-or-later
import { createHmac } from 'node:crypto';
import type {
  KeepassAdapter,
  KeepassCliRunner,
  KeepassRoot,
  KeepassVerification,
  SecurePrompt
} from './keepass-adapter.js';
import { redact } from './redact.js';

export type TotpProviderKind = 'keepassxc-totp';

export interface TotpProviderConfig {
  adapter: KeepassAdapter;
  root: KeepassRoot;
  cli: KeepassCliRunner;
  verifiedTotp?: boolean;
  verification?: KeepassVerification;
  securePrompt?: SecurePrompt;
  now?: () => number;
}

export interface TotpCodeResult {
  readonly ok: boolean;
  /**
   * Real 6-digit code; present ONLY on ok. This is the SINGLE permitted carrier
   * of the code. It must never appear in RouteResult, asRouteDependency()'s
   * return value, argv, child env, logs, reason strings, or persistent state.
   */
  readonly code?: string;
  readonly source: 'keepassxc-totp' | 'unavailable';
  readonly verification: KeepassVerification;
  readonly manualGate: 'PENDING';
  readonly reason?: string;
}

export interface TotpProvider {
  readonly kind: TotpProviderKind;
  readCode(): TotpCodeResult;
  asRouteDependency(): () => { ok: boolean; reason?: string };
}

export interface TotpComputeOptions {
  digits?: number;
  periodSeconds?: number;
  algorithm?: 'sha1' | 'sha256' | 'sha512';
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const REDACTED = '[REDACTED]';
const UNVERIFIED_REASON = 'KEEPASS UNVERIFIED: TOTP provider requires explicit verifiedOperations.totp authorization';

/**
 * Strict RFC 4648 base32 decode. Whitespace and trailing '=' padding are
 * tolerated; every other character outside [A-Z2-7] is rejected before any
 * byte is produced. The thrown error never contains input material.
 */
export function decodeBase32(value: string): Uint8Array {
  if (typeof value !== 'string') {
    throw new Error('base32: input must be a string');
  }
  const normalized = value.replace(/\s+/g, '').replace(/=+$/, '').toUpperCase();
  if (normalized.length === 0) {
    throw new Error('base32: empty input');
  }
  let bits = '';
  for (const character of normalized) {
    const index = BASE32_ALPHABET.indexOf(character);
    if (index < 0) {
      throw new Error('base32: invalid character');
    }
    bits += index.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let offset = 0; offset + 8 <= bits.length; offset += 8) {
    bytes.push(Number.parseInt(bits.slice(offset, offset + 8), 2));
  }
  return new Uint8Array(bytes);
}

/**
 * RFC 6238 TOTP: 8-byte big-endian counter, HMAC, RFC 4226 §5.4 dynamic
 * truncation, then modulo 10^digits with left padding.
 */
export function computeTotp(
  seedBase32: string,
  epochMs: number,
  options: TotpComputeOptions = {}
): string {
  const digits = options.digits ?? 6;
  const periodSeconds = options.periodSeconds ?? 30;
  const algorithm = options.algorithm ?? 'sha1';
  if (digits < 1 || digits > 10) throw new Error('totp: digits out of range');
  if (periodSeconds < 1) throw new Error('totp: period out of range');
  if (!Number.isFinite(epochMs)) throw new Error('totp: clock out of range');

  const key = decodeBase32(seedBase32);
  const counter = Math.floor(epochMs / 1000 / periodSeconds);
  const counterBytes = Buffer.alloc(8);
  counterBytes.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac(algorithm, key).update(counterBytes).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary = (((digest[offset]! & 0x7f) << 24)
    | (digest[offset + 1]! << 16)
    | (digest[offset + 2]! << 8)
    | digest[offset + 3]!) >>> 0;
  const modulus = 10 ** digits;
  return String(binary % modulus).padStart(digits, '0');
}

/**
 * redact() only masks known secret formats. It does NOT mask a base32 seed or
 * a 6-digit code, so exact forbidden values are replaced here, plus a
 * conservative pass for any long base32-like token that could be a seed echo.
 */
function safeReason(value: string, forbidden: readonly string[]): string {
  let reason = redact(value);
  for (const item of forbidden) {
    if (item.length > 0) {
      reason = reason.split(item).join(REDACTED);
    }
  }
  return reason.replace(/\b[A-Z2-7]{16,}\b/g, REDACTED);
}

/**
 * Real KeePassXC -> RFC 6238 code provider. Fail-closed unless the caller
 * explicitly sets `verifiedTotp`. The adapter's own `verifiedOperations.totp`
 * gate is a second independent guard this factory cannot bypass.
 */
export function createKeePassTotpProvider(config: TotpProviderConfig): TotpProvider {
  const fallbackVerification = config.verification ?? 'mock-or-contract-only';
  const readCode = (): TotpCodeResult => {
    if (config.verifiedTotp !== true) {
      return Object.freeze({
        ok: false,
        source: 'unavailable',
        verification: fallbackVerification,
        manualGate: 'PENDING',
        reason: UNVERIFIED_REASON
      });
    }

    let seed: string | undefined;
    let code: string | undefined;
    try {
      const inspected = config.adapter.inspectEntry({
        root: config.root,
        operation: 'totp',
        cli: config.cli,
        ...(config.securePrompt ? { securePrompt: config.securePrompt } : {})
      });
      if (!inspected.ok) {
        return Object.freeze({
          ok: false,
          source: 'unavailable',
          verification: fallbackVerification,
          manualGate: 'PENDING',
          reason: safeReason(inspected.error, [seed ?? '', code ?? ''])
        });
      }

      seed = inspected.stdout[0] ?? '';
      if (seed.length === 0) {
        return Object.freeze({
          ok: false,
          source: 'unavailable',
          verification: inspected.verification,
          manualGate: 'PENDING',
          reason: 'KEEPASS UNAVAILABLE: read-only adapter returned no TOTP seed'
        });
      }
      code = computeTotp(seed, (config.now ?? Date.now)());
      return Object.freeze({
        ok: true,
        code,
        source: 'keepassxc-totp',
        verification: inspected.verification,
        manualGate: 'PENDING'
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return Object.freeze({
        ok: false,
        source: 'unavailable',
        verification: fallbackVerification,
        manualGate: 'PENDING',
        reason: safeReason(message, [seed ?? '', code ?? ''])
      });
    } finally {
      seed = undefined;
      code = undefined;
    }
  };

  return Object.freeze({
    kind: 'keepassxc-totp' as const,
    readCode,
    asRouteDependency: () => () => {
      const result = readCode();
      return { ok: result.ok, ...(result.reason ? { reason: result.reason } : {}) };
    }
  });
}
