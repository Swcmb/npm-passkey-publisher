// SPDX-License-Identifier: GPL-3.0-or-later
import { EXIT_CODES } from './exit-codes.js';
import { containsSecret, redact } from './redact.js';

export interface ApprovalCapability {
  manifestHash: string;
  operations: readonly string[];
  candidateArtifactDigest: string;
  expiresAt: string;
}

export interface CapabilityRequest {
  manifestHash: string;
  operation: string;
  candidateArtifactDigest: string;
  now: Date;
  spawn?: (...args: unknown[]) => never;
  registry?: { publish?: (...args: unknown[]) => never; write?: (...args: unknown[]) => never };
}

export type CapabilityResult =
  | { ok: true }
  | { ok: false; exitCode: number; error: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function failure(field: string, reason: string, exposedValue?: string): CapabilityResult {
  const value = exposedValue === undefined ? '' : `; value=${redact(exposedValue)}`;
  const redactedValue = exposedValue === undefined ? '' : ' [REDACTED]';
  return {
    ok: false,
    exitCode: EXIT_CODES.policyBlock,
    error: redact(`APPROVAL BLOCKED: field=${field} ${reason}${value}${redactedValue}`)
  };
}

function findSecretField(value: unknown, field: string, visited: WeakSet<object>): string | undefined {
  if (typeof value === 'string') {
    if (!containsSecret(value)) return undefined;
    return field === '' ? redact(value) : field;
  }
  if (Array.isArray(value)) {
    for (const [index, child] of value.entries()) {
      const found = findSecretField(child, `${field}[${index}]`, visited);
      if (found) return found;
    }
    return undefined;
  }
  if (isObject(value)) {
    if (visited.has(value)) return undefined;
    visited.add(value);
    for (const [key, child] of Object.entries(value)) {
      const found = findSecretField(child, field ? `${field}.${key}` : key, visited);
      if (found) return found;
    }
  }
  return undefined;
}

export function validateCapability(capability: unknown, request: CapabilityRequest): CapabilityResult {
  for (const [field, value] of [
    ['manifestHash', request.manifestHash],
    ['operation', request.operation],
    ['candidateArtifactDigest', request.candidateArtifactDigest]
  ] as const) {
    if (typeof value === 'string' && containsSecret(value)) {
      return failure(`request.${field}`, 'contains a secret sentinel', value);
    }
  }

  const capabilitySecret = findSecretField(capability, '', new WeakSet());
  if (capabilitySecret) {
    return failure('capability', 'contains a secret sentinel', capabilitySecret);
  }

  if (!isObject(capability)) {
    return failure('capability', 'is missing or malformed');
  }

  const { manifestHash, operations, candidateArtifactDigest, expiresAt } = capability;

  if (typeof expiresAt !== 'string' || Number.isNaN(Date.parse(expiresAt))) {
    return failure('expiresAt', 'is not a valid timestamp');
  }
  if (Date.parse(expiresAt) <= request.now.getTime()) {
    return failure('expiresAt', 'is expired');
  }

  if (typeof manifestHash !== 'string' || manifestHash !== request.manifestHash) {
    return failure(
      'manifestHash',
      'does not match the requested manifest',
      typeof manifestHash === 'string' ? manifestHash : undefined
    );
  }

  if (!Array.isArray(operations) || !operations.includes(request.operation)) {
    return failure('operations', 'does not include the requested operation');
  }

  if (
    typeof candidateArtifactDigest !== 'string'
    || candidateArtifactDigest !== request.candidateArtifactDigest
  ) {
    return failure('candidateArtifactDigest', 'does not match the candidate artifact');
  }

  return { ok: true };
}
