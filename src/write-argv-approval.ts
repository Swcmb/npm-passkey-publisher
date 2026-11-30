// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Explicit argv authorization model for human-gated batch writes.
 *
 * This is the answer to "who approves each write's exact npm argv": an operator
 * supplies a signed-by-hand approval document through the explicit
 * {@link WRITE_APPROVAL_ENV} boundary. The document binds an exact argv array to
 * an operation's identity (operationId + catalogId + package). The tool never
 * derives, expands, or invents argv from a manifest or catalog shape — it only
 * returns argv that was listed verbatim in the approval document.
 *
 * Composition with the existing capability gate:
 * - `NPM_PASSKEY_BATCH_APPROVAL` (via `authorizeWrite`) already binds each
 *   executable operation to the manifest hash, candidate digest and expiry.
 * - This document binds the *exact argv* for that operation.
 * Both must pass. Every write still runs through `runRealChallenge`, where a
 * HUMAN confirms the passkey; nothing here automates confirmation or UIA.
 *
 * Fail-closed: any malformed document, secret sentinel, secret-bearing flag,
 * newline, operation/catalog/package mismatch, or absent document yields no
 * provider or `undefined` from the provider -> the write is blockedByPolicy.
 */
import { containsSecret, redact } from './redact.js';
import type { WriteArgvProvider } from './human-gated-executor.js';

/** Explicit env boundary carrying the approval document JSON. */
export const WRITE_APPROVAL_ENV = 'NPM_PASSKEY_WRITE_APPROVAL';

/** Reject flags that could carry credentials, regardless of value form. */
const SECRET_FLAG_PATTERN = /^--?(?:password|password-file|passwd|pw|passphrase|secret|token|otp|credential|auth(?:|-type|-token)|api[-_]?key|bearer|cookie|userconfig|proxy|registry|cache|ca|cert|key|https-key|sso)(?:=|$)/i;
/** Operation ids are manifest-defined but must be plain, safe tokens. */
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/** npm package names, optionally scoped. Aligned with npm-exec's sameShape. */
const PACKAGE_NAME_PATTERN = /^(?:@[A-Za-z0-9._-]+\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** Catalog ids are plain tokens like `npm-stage-approve`. */
const CATALOG_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface ApprovedWrite {
  readonly catalogId: string;
  readonly package?: string;
  readonly argv: readonly string[];
}

export interface WriteApprovalDocument {
  readonly version: 1;
  readonly writes: Readonly<Record<string, ApprovedWrite>>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeArg(arg: unknown): arg is string {
  if (typeof arg !== 'string' || arg.length === 0 || arg.length > 4096) return false;
  if (arg.includes('\n') || arg.includes('\r') || arg.includes('\0')) return false;
  if (containsSecret(arg) || SECRET_FLAG_PATTERN.test(arg)) return false;
  return true;
}

function parseApprovedWrite(raw: unknown): ApprovedWrite | undefined {
  if (!isObject(raw)) return undefined;
  const { catalogId, argv } = raw;
  const packageName = raw['package'];
  if (typeof catalogId !== 'string' || !CATALOG_ID_PATTERN.test(catalogId) || containsSecret(catalogId)) {
    return undefined;
  }
  if (packageName !== undefined) {
    if (
      typeof packageName !== 'string'
      || !PACKAGE_NAME_PATTERN.test(packageName)
      || containsSecret(packageName)
    ) return undefined;
  }
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every(safeArg)) return undefined;
  return Object.freeze({
    catalogId,
    ...(packageName === undefined ? {} : { package: packageName }),
    argv: Object.freeze([...argv] as string[])
  });
}

/**
 * Parse and strictly validate an approval document. Returns `undefined` (never
 * throws) for any invalid input so the caller stays fail-closed.
 */
export function parseWriteApproval(raw: string | undefined): WriteApprovalDocument | undefined {
  if (typeof raw !== 'string' || raw.trim().length === 0) return undefined;
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw.trim());
  } catch {
    return undefined;
  }
  if (!isObject(decoded) || decoded['version'] !== 1) return undefined;
  const writesRaw = decoded['writes'];
  if (!isObject(writesRaw) || Object.keys(writesRaw).length === 0) return undefined;
  const writes: Record<string, ApprovedWrite> = {};
  for (const [operationId, value] of Object.entries(writesRaw)) {
    if (!ID_PATTERN.test(operationId) || containsSecret(operationId)) return undefined;
    const approved = parseApprovedWrite(value);
    if (approved === undefined) return undefined;
    writes[operationId] = approved;
  }
  return Object.freeze({ version: 1 as const, writes: Object.freeze(writes) });
}

/**
 * Create a WriteArgvProvider from a validated approval document. The provider
 * returns the exact approved argv only when the request matches the approved
 * operation identity; otherwise `undefined` (the executor blocks it).
 */
export function createApprovedArgvProvider(
  document: WriteApprovalDocument | undefined
): WriteArgvProvider | undefined {
  if (document === undefined) return undefined;
  return (request) => {
    // Own-property only: inherited keys (e.g. __proto__, constructor) must never
    // be treated as approved writes, even though they lack a catalogId today.
    if (!Object.hasOwn(document.writes, request.operationId)) return undefined;
    const approved = document.writes[request.operationId];
    if (approved === undefined) return undefined;
    if (approved.catalogId !== request.catalogId) return undefined;
    if (approved.package !== request.packageName) return undefined;
    // Return a defensive frozen copy; the executor re-validates secrecy/shape.
    return Object.freeze([...approved.argv]);
  };
}

/** Convenience: read + validate the approval document from an env-like map. */
export function approvalFromEnv(env: Readonly<Record<string, string | undefined>>): WriteApprovalDocument | undefined {
  return parseWriteApproval(env[WRITE_APPROVAL_ENV]);
}

/** Redacted diagnostic for logs; never includes argv content. */
export function approvalSummary(document: WriteApprovalDocument | undefined): string {
  if (document === undefined) return 'write approval: absent (all writes blocked)';
  return redact(`write approval: version=${document.version} operations=${Object.keys(document.writes).length}`);
}
