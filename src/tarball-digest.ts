// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Tarball digest reading and digest-form normalisation.
 *
 * The Registry exposes `dist.integrity` as an SRI string (`sha512-<base64>`)
 * and `dist.shasum` as SHA-1 hex. A candidate artifact approved as
 * `sha256:<hex>` therefore cannot be compared to that SRI string directly, and
 * `registry-read-boundary` deliberately refuses to guess. This module closes
 * that gap without guessing: it reads the exact tarball bytes and computes
 * SHA-256 locally, so an approved `sha256:<hex>` can be compared against
 * observed bytes rather than against an SRI string of a different algorithm.
 *
 * Every function is fail-closed. An unparseable digest yields `undefined`
 * (never a match), and an unreadable file throws instead of returning a digest
 * for bytes that were not read.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export type DigestAlgorithm = 'sha1' | 'sha256' | 'sha512';

export interface ParsedDigest {
  readonly algorithm: DigestAlgorithm;
  /** Lowercase hex body, no prefix. */
  readonly hex: string;
}

const HEX_BODY: Readonly<Record<DigestAlgorithm, RegExp>> = Object.freeze({
  sha1: /^[0-9a-f]{40}$/,
  sha256: /^[0-9a-f]{64}$/,
  sha512: /^[0-9a-f]{128}$/
});

const SRI_BODY: Readonly<Record<DigestAlgorithm, RegExp>> = Object.freeze({
  sha1: /^sha1-[A-Za-z0-9+/]{27}=$/,
  sha256: /^sha256-[A-Za-z0-9+/]{43}=$/,
  sha512: /^sha512-[A-Za-z0-9+/]{86}==$/
});

/**
 * Parse the digest forms this project actually meets: `sha256:<hex>`,
 * `sha512:<hex>`, and SRI `sha256-<base64>` / `sha512-<base64>`.
 * Anything else is `undefined` — cross-form guessing is what this module exists
 * to avoid.
 */
export function parseDigest(value: unknown): ParsedDigest | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  const colon = /^(sha1|sha256|sha512):([0-9a-fA-F]+)$/.exec(text);
  if (colon !== null) {
    const algorithm = colon[1] as DigestAlgorithm;
    const hex = (colon[2] as string).toLowerCase();
    return HEX_BODY[algorithm].test(hex) ? { algorithm, hex } : undefined;
  }
  for (const algorithm of ['sha1', 'sha256', 'sha512'] as const) {
    if (!SRI_BODY[algorithm].test(text)) continue;
    const base64 = text.slice(algorithm.length + 1);
    const hex = Buffer.from(base64, 'base64').toString('hex');
    return HEX_BODY[algorithm].test(hex) ? { algorithm, hex } : undefined;
  }
  return undefined;
}

/** Render a hex body as the SRI form the Registry uses. */
export function toSriDigest(parsed: ParsedDigest): string {
  return `${parsed.algorithm}-${Buffer.from(parsed.hex, 'hex').toString('base64')}`;
}

/** Render a hex body as the `algorithm:hex` form. */
export function toPrefixedDigest(parsed: ParsedDigest): string {
  return `${parsed.algorithm}:${parsed.hex}`;
}

/**
 * Compare two digests. Returns `undefined` when either form is unparseable or
 * the algorithms differ — an incomparable pair is never reported as a match.
 */
export function digestsEqual(left: unknown, right: unknown): boolean | undefined {
  const a = parseDigest(left);
  const b = parseDigest(right);
  if (a === undefined || b === undefined) return undefined;
  if (a.algorithm !== b.algorithm) return undefined;
  return a.hex === b.hex;
}

/** Compute the exact digest of the bytes at `filePath`. Throws if unreadable. */
export function digestOfFile(filePath: string, algorithm: DigestAlgorithm = 'sha256'): ParsedDigest {
  const bytes = readFileSync(filePath);
  const hex = createHash(algorithm).update(bytes).digest('hex');
  return Object.freeze({ algorithm, hex });
}

/** `sha256:<hex>` of a local tarball, the form an operator approves by hand. */
export function sha256OfFile(filePath: string): string {
  return toPrefixedDigest(digestOfFile(filePath, 'sha256'));
}

/**
 * True only when the approved digest matches the bytes actually on disk.
 * Different algorithms are not compared; call `digestOfFile` with the approved
 * algorithm when the caller needs a cross-algorithm answer.
 */
export function fileMatchesDigest(filePath: string, approvedDigest: unknown): boolean | undefined {
  const approved = parseDigest(approvedDigest);
  if (approved === undefined) return undefined;
  const actual = digestOfFile(filePath, approved.algorithm);
  return actual.hex === approved.hex;
}
