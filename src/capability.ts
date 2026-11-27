// SPDX-License-Identifier: GPL-3.0-or-later
import { EXIT_CODES } from './exit-codes.js';
import { redact } from './redact.js';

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
}

export type CapabilityResult =
  | { ok: true }
  | { ok: false; exitCode: number; error: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function failure(field: string, reason: string, exposedValue?: string): CapabilityResult {
  const value = exposedValue === undefined ? '' : `; value=${redact(exposedValue)}`;
  return {
    ok: false,
    exitCode: EXIT_CODES.policyBlock,
    error: redact(`APPROVAL BLOCKED: field=${field} ${reason}${value}`)
  };
}

export function validateCapability(capability: unknown, request: CapabilityRequest): CapabilityResult {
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
