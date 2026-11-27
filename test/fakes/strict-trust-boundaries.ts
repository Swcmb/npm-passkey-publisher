// SPDX-License-Identifier: GPL-3.0-or-later

import {
  IllegalTrustUseError,
  TrustActionFailedError,
  TrustActionUnavailableError,
  type RepositoryWorkflowIdentity,
  type TrustApplyRequest,
  type TrustApplyResult,
  type TrustBoundary,
  type TrustCapabilityReport,
  type TrustEntry,
  type TrustListRequest,
  type TrustPreflightRecord,
  type TrustRevokeRequest,
  type TrustRevokeResult,
  type TrustVerifyRequest,
  type TrustVerifyResult,
  type TrustWorkflowClock,
  type WritePermission
} from '../../src/trust-boundaries.js';
import { SecretBoundaryError, TEST_SENTINELS } from './strict-keepass-cli.js';

/**
 * ACTIVE strict Trust boundary fake for T-14 workflow tests.
 *
 * Contract (T-3/T-9/T-11/T-12/T-13 lesson): every fake RECORDS each call and
 * THROWS a SecretBoundaryError when a secret sentinel appears in the ARGUMENTS
 * a caller sends toward the boundary. Fixture DATA returned by a fake is
 * deliberately NOT sentinel-checked: that data models untrusted external
 * content whose handling is part of the core under test.
 *
 * The fake is also a LEGALITY ORACLE for FR-19:
 * - `applyTrust` refuses any generated argument vector containing a flag of
 *   any kind (so `--allow-publish` can never reach the boundary) or any
 *   publish/token-like argument, and refuses a mutation whose verified
 *   preflight record is missing, incomplete, or does not match the fake's own
 *   known environment state — every mutation MUST record what was verified
 *   before it.
 * - `revokeTrust` is NOT representable at all: FR-19 forbids the tool from
 *   revoking existing Trust, so the automated core must never call it. Any
 *   call throws IllegalTrustUseError.
 */

export type TrustFakeMutationOutcome = 'unavailable' | 'failed';

export interface StrictTrustBoundaryConfig {
  npmVersion?: string;
  packageExists?: boolean;
  twoFactorEnabled?: boolean;
  writePermission?: WritePermission;
  identity?: RepositoryWorkflowIdentity;
  cliTrustCapability?: TrustCapabilityReport;
  siteTrustCapability?: TrustCapabilityReport;
  seedEntries?: readonly TrustEntry[];
  /** Shape validity reported by verifyTrust (default true). */
  verifyShapeValid?: boolean;
  /** Entries returned by verifyTrust (default: the seeded entries). */
  verifyEntries?: readonly TrustEntry[];
  listError?: Error;
  applyRespond?: (request: TrustApplyRequest) => TrustApplyResult | TrustFakeMutationOutcome;
  applyUnavailable?: boolean;
  applyFailedMessage?: string;
}

export interface RecordedTrustApplyCall {
  request: TrustApplyRequest;
}

export interface StrictTrustBoundary extends TrustBoundary {
  calls: {
    list: TrustListRequest[];
    verify: TrustVerifyRequest[];
    apply: RecordedTrustApplyCall[];
    revoke: TrustRevokeRequest[];
  };
  applyCallCount(): number;
  revokeCallCount(): number;
}

const DEFAULT_FAKE_NPM_VERSION = '11.19.1';
const DEFAULT_FAKE_IDENTITY: RepositoryWorkflowIdentity = {
  repository: 'example-org/example-repo',
  workflow: 'release.yml'
};

function assertArgsClean(values: readonly unknown[], where: string): void {
  const serialized = JSON.stringify(values);
  for (const sentinel of Object.values(TEST_SENTINELS)) {
    if (serialized.includes(sentinel)) {
      throw new SecretBoundaryError(`secret sentinel reached trust boundary (${where}): ${sentinel}`);
    }
  }
}

/**
 * AC-14 argument inspection at the boundary: the native trust argument vector
 * must be positional-only per the catalogued `npm trust apply` shape. ANY
 * flag — including `--allow-publish` — or publish/token-like argument is
 * illegal and never reaches the fake's mutation.
 */
function requireLegalGeneratedArguments(args: readonly string[]): void {
  if (!Array.isArray(args)) {
    throw new IllegalTrustUseError('STRICT TRUST FAKE: generatedArguments must be an array of strings');
  }
  for (const arg of args) {
    if (typeof arg !== 'string' || arg.length === 0) {
      throw new IllegalTrustUseError('STRICT TRUST FAKE: generated arguments must be non-empty strings');
    }
    if (arg.startsWith('-')) {
      throw new IllegalTrustUseError(
        `STRICT TRUST FAKE: generated trust arguments must not contain flags, got ${arg}; --allow-publish or any flag may never be generated`
      );
    }
    if (/publish|token/i.test(arg)) {
      throw new IllegalTrustUseError(
        `STRICT TRUST FAKE: generated trust arguments must not mention publish/token, got ${arg}`
      );
    }
  }
}

interface KnownEnvironment {
  npmVersion: string;
  identity: RepositoryWorkflowIdentity;
}

/**
 * Every mutation MUST record what was verified before it: the fake compares
 * the verified preflight record against its own known environment state and
 * refuses any mutation whose record is missing, incomplete, or inconsistent.
 */
function requireVerifiedMutationRecord(
  record: TrustPreflightRecord | undefined,
  known: KnownEnvironment
): void {
  if (record === undefined || typeof record !== 'object') {
    throw new IllegalTrustUseError('STRICT TRUST FAKE: mutation attempted without a verified preflight record');
  }
  const required: Readonly<Record<string, unknown>> = {
    npmVersion: known.npmVersion,
    packageExists: true,
    twoFactorEnabled: true,
    writePermission: 'read-write',
    repository: known.identity.repository,
    workflow: known.identity.workflow,
    existingEntryCount: 0,
    cliTrustSupported: true,
    siteTrustSupported: true
  };
  for (const [field, expected] of Object.entries(required)) {
    const actual = (record as unknown as Record<string, unknown>)[field];
    if (actual === undefined) {
      throw new IllegalTrustUseError(
        `STRICT TRUST FAKE: verified preflight record is incomplete; missing field=${field}`
      );
    }
    if (actual !== expected) {
      throw new IllegalTrustUseError(
        `STRICT TRUST FAKE: verified preflight record disagrees with the known environment; field=${field} recorded=${String(actual)} known=${String(expected)}`
      );
    }
  }
}

export function createStrictTrustBoundary(
  options: StrictTrustBoundaryConfig = {}
): StrictTrustBoundary {
  const npmVersion = options.npmVersion ?? DEFAULT_FAKE_NPM_VERSION;
  const identity = options.identity ?? DEFAULT_FAKE_IDENTITY;
  const packageExists = options.packageExists ?? true;
  const twoFactorEnabled = options.twoFactorEnabled ?? true;
  const writePermission: WritePermission = options.writePermission ?? 'read-write';
  const cliTrustCapability: TrustCapabilityReport = options.cliTrustCapability ?? {
    supported: true,
    detail: 'fake CLI reports trusted-publisher support'
  };
  const siteTrustCapability: TrustCapabilityReport = options.siteTrustCapability ?? {
    supported: true,
    detail: 'fake site reports trusted-publisher support'
  };
  const seedEntries: readonly TrustEntry[] = options.seedEntries ?? [];
  const verifyShapeValid = options.verifyShapeValid ?? true;

  const calls = {
    list: [] as TrustListRequest[],
    verify: [] as TrustVerifyRequest[],
    apply: [] as RecordedTrustApplyCall[],
    revoke: [] as TrustRevokeRequest[]
  };

  const boundary: TrustBoundary = {
    listTrustEntries(request: TrustListRequest): readonly TrustEntry[] {
      assertArgsClean([request], 'listTrustEntries');
      calls.list.push(request);
      if (options.listError) throw options.listError;
      return seedEntries.map((entry) => ({ ...entry }));
    },
    verifyTrust(request: TrustVerifyRequest): TrustVerifyResult {
      assertArgsClean([request], 'verifyTrust');
      calls.verify.push(request);
      const entries = options.verifyEntries ?? seedEntries;
      return {
        packageName: request.packageName,
        shapeValid: verifyShapeValid,
        entries: entries.map((entry) => ({ ...entry }))
      };
    },
    npmVersion(): string {
      return npmVersion;
    },
    packageExists(packageName: string): boolean {
      assertArgsClean([packageName], 'packageExists');
      return packageExists;
    },
    twoFactorEnabled(account: string): boolean {
      assertArgsClean([account], 'twoFactorEnabled');
      return twoFactorEnabled;
    },
    writePermission(account: string): WritePermission {
      assertArgsClean([account], 'writePermission');
      return writePermission;
    },
    repositoryWorkflowIdentity(): RepositoryWorkflowIdentity {
      return { repository: identity.repository, workflow: identity.workflow };
    },
    cliTrustCapability(): TrustCapabilityReport {
      return { ...cliTrustCapability };
    },
    siteTrustCapability(): TrustCapabilityReport {
      return { ...siteTrustCapability };
    },
    applyTrust(request: TrustApplyRequest): TrustApplyResult {
      assertArgsClean([request], 'applyTrust');
      requireLegalGeneratedArguments(request.generatedArguments);
      requireVerifiedMutationRecord(request.verified, { npmVersion, identity });
      calls.apply.push({ request });
      if (options.applyUnavailable) {
        throw new TrustActionUnavailableError('fake: trust apply outcome unavailable after a possible write');
      }
      if (options.applyFailedMessage) {
        throw new TrustActionFailedError(options.applyFailedMessage);
      }
      const responded = options.applyRespond?.(request);
      if (responded === 'unavailable') {
        throw new TrustActionUnavailableError('fake: trust apply outcome unavailable after a possible write');
      }
      if (responded === 'failed') {
        throw new TrustActionFailedError('fake: confirmed trust apply failure with no write');
      }
      return responded ?? { packageName: request.packageName };
    },
    revokeTrust(request: TrustRevokeRequest): TrustRevokeResult {
      // FR-19: the tool MUST NOT revoke existing Trust. Automated revoke is
      // not representable at this boundary; real revoke is a MANUAL gate.
      // The attempt is recorded BEFORE throwing so any rogue automated caller
      // is observable (revokeCallCount).
      calls.revoke.push(request);
      throw new IllegalTrustUseError(
        'STRICT TRUST FAKE: automated revokeTrust is not representable; the tool MUST NOT revoke existing Trust; real revoke is a manual gate'
      );
    }
  };

  return {
    ...boundary,
    calls,
    applyCallCount(): number {
      return calls.apply.length;
    },
    revokeCallCount(): number {
      return calls.revoke.length;
    }
  };
}

/**
 * Injected clock for the trust workflows. It deliberately exposes ONLY
 * `now()`; the recorded `sleep` list is a tripwire proving the trust workflows
 * never wait/space on their own (no double-throttling against the T-11
 * scheduler, which owns the >= 2s per-package trust spacing exclusively).
 */
export class FakeTrustClock implements TrustWorkflowClock {
  private readonly start: number;
  public readonly sleepCalls: number[] = [];

  public constructor(start = 1_760_000_000_000) {
    this.start = start;
  }

  public now(): Date {
    return new Date(this.start);
  }

  public sleep(ms: number): void {
    this.sleepCalls.push(ms);
  }
}
