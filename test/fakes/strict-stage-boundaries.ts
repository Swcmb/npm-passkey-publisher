// SPDX-License-Identifier: GPL-3.0-or-later
import {
  IllegalStageUseError,
  RegistryReadUnavailableError,
  StageActionFailedError,
  StageActionUnavailableError,
  type DirectPublishRequest,
  type DirectPublishResult,
  type RegistryBoundary,
  type RegistryVersionMetadata,
  type StageActionResult,
  type StageApprovalRecord,
  type StageBoundary,
  type StageDownloadDescriptor,
  type StageListRequest,
  type StagePublishRequest,
  type StagePublishResult,
  type StageRecord,
  type StageWorkflowClock
} from '../../src/stage-boundaries.js';
import { SecretBoundaryError, TEST_SENTINELS } from './strict-keepass-cli.js';

/**
 * ACTIVE strict Stage/Registry boundary fakes for T-13 workflow tests.
 *
 * Contract (T-3/T-9/T-11/T-12 lesson): every fake RECORDS each call and THROWS
 * a SecretBoundaryError when a secret sentinel appears in the ARGUMENTS a
 * caller sends toward the boundary. Fixture DATA returned by a fake (read-back
 * digests, registry metadata) is deliberately NOT sentinel-checked: that data
 * models untrusted external content whose handling is part of the core under
 * test. Fakes also reject ILLEGAL use: publishing a non-.tgz package-spec,
 * approving/rejecting/inspecting an unknown Stage ID, or an incomplete
 * approval record all throw IllegalStageUseError instead of succeeding.
 */

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

/** Models `outcome unavailable after a possible write` vs `confirmed failure`. */
export type StageFakeOutcome = 'unavailable' | 'failed';

export interface StrictStageBoundaryConfig {
  /** Stage ID returned by a successful publish (deterministic per test). */
  publishStageId?: string;
  /**
   * Stage IDs that already exist from a previous session (legality oracle seed),
   * e.g. when testing approve/reject without a publish in the same harness.
   */
  seedPublishedStageIds?: readonly string[];
  /** Stage IDs whose staged artifact read-back throws StageActionUnavailableError. */
  readArtifactUnavailable?: readonly string[];
  /** Digest (sha256:<hex>) returned by read-back for each Stage ID. */
  readArtifactDigests?: Readonly<Record<string, string>>;
  /** Digest used when a published Stage ID has no specific read-back config. */
  defaultReadDigest?: string;
  /** Full-control publish hook: return a result, or 'unavailable'/'failed'. */
  publishRespond?: (request: StagePublishRequest) => StagePublishResult | StageFakeOutcome;
  /** Simulate a timeout/unavailable outcome after a possible write. */
  publishUnavailable?: boolean;
  /** Simulate a confirmed failure (no write). */
  publishFailedMessage?: string;
  /** Full-control approve hook: return a result, or 'unavailable'/'failed'. */
  approveRespond?: (stageId: string, record: StageApprovalRecord) => StageActionResult | StageFakeOutcome;
  approveUnavailable?: readonly string[];
  approveFailed?: readonly string[];
  /** Full-control reject hook: return a result, or 'unavailable'/'failed'. */
  rejectRespond?: (stageId: string) => StageActionResult | StageFakeOutcome;
  rejectUnavailable?: readonly string[];
  rejectFailed?: readonly string[];
  /** Full-control direct publish hook: return a result, or 'unavailable'/'failed'. */
  publishDirectRespond?: (request: DirectPublishRequest) => DirectPublishResult | StageFakeOutcome;
  publishDirectUnavailable?: boolean;
  publishDirectFailedMessage?: string;
  /** Simulate a read-only list failure (native command refused). */
  listError?: Error;
  /** Full-control list hook: return the records for the request. */
  listRespond?: (request: StageListRequest) => readonly StageRecord[];
  /** Simulate a read-only inspect failure (native command refused). */
  inspectError?: Error;
  /** Full-control inspect hook: return the record for the Stage ID. */
  inspectRespond?: (stageId: string) => StageRecord;
  /** Simulate a read-only download failure (native command refused). */
  downloadError?: Error;
  /** Full-control download hook: return the descriptor for the Stage ID. */
  downloadRespond?: (stageId: string) => StageDownloadDescriptor;
}

export interface RecordedPublishCall {
  request: StagePublishRequest;
}

export interface RecordedApproveCall {
  stageId: string;
  record: StageApprovalRecord;
}

export interface StrictStageBoundary extends StageBoundary {
  calls: {
    publish: RecordedPublishCall[];
    publishDirect: DirectPublishRequest[];
    list: StageListRequest[];
    inspect: string[];
    download: string[];
    readArtifact: string[];
    approve: RecordedApproveCall[];
    reject: string[];
  };
  /** Stage IDs published through this fake (legality oracle). */
  publishedStageIds: ReadonlySet<string>;
  /** Total publish-family write calls (publish + publishDirect). */
  totalWriteCalls(): number;
}

function assertArgsClean(values: readonly unknown[], where: string): void {
  const serialized = JSON.stringify(values);
  for (const sentinel of Object.values(TEST_SENTINELS)) {
    if (serialized.includes(sentinel)) {
      throw new SecretBoundaryError(`secret sentinel reached stage boundary (${where}): ${sentinel}`);
    }
  }
}

function requireTgzPackageSpec(artifactPath: string): void {
  if (typeof artifactPath !== 'string' || !artifactPath.endsWith('.tgz')) {
    throw new IllegalStageUseError(
      `STRICT STAGE FAKE: package-spec must be the frozen .tgz artifact, got ${String(artifactPath)}; directory-based repacking is never acceptable`
    );
  }
}

export function createStrictStageBoundary(config: StrictStageBoundaryConfig = {}): StrictStageBoundary {
  const calls: StrictStageBoundary['calls'] = {
    publish: [],
    publishDirect: [],
    list: [],
    inspect: [],
    download: [],
    readArtifact: [],
    approve: [],
    reject: []
  };
  const publishedStageIds = new Set<string>(config.seedPublishedStageIds ?? []);

  const publishStageId = config.publishStageId ?? 'stage-0001-fake';

  const outcomeError = (outcome: StageFakeOutcome, where: string, detail: string): Error => (
    outcome === 'unavailable'
      ? new StageActionUnavailableError(`STRICT STAGE FAKE: ${where} outcome unavailable after possible write${detail ? `: ${detail}` : ''}`)
      : new StageActionFailedError(`STRICT STAGE FAKE: ${where} confirmed failure${detail ? `: ${detail}` : ''}`)
  );

  const boundary: StageBoundary = {
    publish(request: StagePublishRequest): StagePublishResult {
      assertArgsClean([request], 'publish');
      requireTgzPackageSpec(request.artifactPath);
      calls.publish.push({ request });
      if (config.publishRespond) {
        const outcome = config.publishRespond(request);
        if (outcome !== 'unavailable' && outcome !== 'failed') {
          publishedStageIds.add(outcome.stageId);
          return outcome;
        }
        throw outcomeError(outcome, 'publish', config.publishFailedMessage ?? '');
      }
      if (config.publishUnavailable) throw new StageActionUnavailableError('STRICT STAGE FAKE: publish outcome unavailable after possible write');
      if (config.publishFailedMessage) throw new StageActionFailedError(`STRICT STAGE FAKE: publish confirmed failure: ${config.publishFailedMessage}`);
      publishedStageIds.add(publishStageId);
      return { stageId: publishStageId };
    },
    publishDirect(request: DirectPublishRequest): DirectPublishResult {
      assertArgsClean([request], 'publishDirect');
      requireTgzPackageSpec(request.artifactPath);
      calls.publishDirect.push(request);
      if (config.publishDirectRespond) {
        const outcome = config.publishDirectRespond(request);
        if (outcome !== 'unavailable' && outcome !== 'failed') return outcome;
        throw outcomeError(outcome, 'publishDirect', config.publishDirectFailedMessage ?? '');
      }
      if (config.publishDirectUnavailable) throw new StageActionUnavailableError('STRICT STAGE FAKE: direct publish outcome unavailable after possible write');
      if (config.publishDirectFailedMessage) throw new StageActionFailedError(`STRICT STAGE FAKE: direct publish confirmed failure: ${config.publishDirectFailedMessage}`);
      return { packageName: request.packageName, packageVersion: request.packageVersion };
    },
    list(request: StageListRequest): readonly StageRecord[] {
      assertArgsClean([request], 'list');
      calls.list.push(request);
      if (config.listError) throw config.listError;
      if (config.listRespond) return config.listRespond(request);
      return [...publishedStageIds].map((stageId) => ({
        stageId,
        packageName: 'unknown',
        packageVersion: 'unknown'
      }));
    },
    inspect(stageId: string): StageRecord {
      assertArgsClean([stageId], 'inspect');
      calls.inspect.push(stageId);
      if (!publishedStageIds.has(stageId)) {
        throw new IllegalStageUseError(`STRICT STAGE FAKE: unknown Stage ID ${stageId}`);
      }
      if (config.inspectError) throw config.inspectError;
      if (config.inspectRespond) return config.inspectRespond(stageId);
      return { stageId, packageName: 'unknown', packageVersion: 'unknown' };
    },
    download(stageId: string): StageDownloadDescriptor {
      assertArgsClean([stageId], 'download');
      calls.download.push(stageId);
      if (!publishedStageIds.has(stageId)) {
        throw new IllegalStageUseError(`STRICT STAGE FAKE: unknown Stage ID ${stageId}`);
      }
      if (config.downloadError) throw config.downloadError;
      if (config.downloadRespond) return config.downloadRespond(stageId);
      return {
        stageId,
        packageName: 'unknown',
        packageVersion: 'unknown',
        filename: `${stageId}.tgz`
      };
    },
    readArtifactDigest(stageId: string): string {
      assertArgsClean([stageId], 'readArtifact');
      calls.readArtifact.push(stageId);
      if (!publishedStageIds.has(stageId)) {
        throw new IllegalStageUseError(`STRICT STAGE FAKE: unknown Stage ID ${stageId}`);
      }
      if (config.readArtifactUnavailable?.includes(stageId)) {
        throw new StageActionUnavailableError('STRICT STAGE FAKE: staged artifact read-back unavailable');
      }
      const digest = config.readArtifactDigests?.[stageId] ?? config.defaultReadDigest;
      if (digest === undefined) {
        throw new Error(`STRICT STAGE FAKE: no read-back digest configured for Stage ID ${stageId}`);
      }
      return digest;
    },
    approve(stageId: string, record: StageApprovalRecord): StageActionResult {
      assertArgsClean([stageId, record], 'approve');
      calls.approve.push({ stageId, record });
      if (!publishedStageIds.has(stageId)) {
        throw new IllegalStageUseError(`STRICT STAGE FAKE: unknown Stage ID ${stageId}`);
      }
      const required: Array<[string, unknown]> = [
        ['packageName', record?.packageName],
        ['packageVersion', record?.packageVersion],
        ['stageId', record?.stageId],
        ['tarballHash', record?.tarballHash],
        ['targetAccount', record?.targetAccount],
        ['manifestHash', record?.manifestHash]
      ];
      for (const [field, value] of required) {
        if (typeof value !== 'string' || value.length === 0) {
          throw new IllegalStageUseError(
            `STRICT STAGE FAKE: approval record field=${field} is missing; approval confirmation must include package, version, Stage ID, tarball hash, target account, and manifest hash`
          );
        }
      }
      if (record.stageId !== stageId) {
        throw new IllegalStageUseError('STRICT STAGE FAKE: approval record stageId does not match the approved Stage ID');
      }
      if (config.approveRespond) {
        const outcome = config.approveRespond(stageId, record);
        if (outcome !== 'unavailable' && outcome !== 'failed') return outcome;
        throw outcomeError(outcome, 'approve', '');
      }
      if (config.approveUnavailable?.includes(stageId)) {
        throw new StageActionUnavailableError('STRICT STAGE FAKE: approve outcome unavailable after possible write');
      }
      if (config.approveFailed?.includes(stageId)) {
        throw new StageActionFailedError('STRICT STAGE FAKE: approve confirmed failure');
      }
      return { stageId };
    },
    reject(stageId: string): StageActionResult {
      assertArgsClean([stageId], 'reject');
      calls.reject.push(stageId);
      if (!publishedStageIds.has(stageId)) {
        throw new IllegalStageUseError(`STRICT STAGE FAKE: unknown Stage ID ${stageId}`);
      }
      if (config.rejectRespond) {
        const outcome = config.rejectRespond(stageId);
        if (outcome !== 'unavailable' && outcome !== 'failed') return outcome;
        throw outcomeError(outcome, 'reject', '');
      }
      if (config.rejectUnavailable?.includes(stageId)) {
        throw new StageActionUnavailableError('STRICT STAGE FAKE: reject outcome unavailable after possible write');
      }
      if (config.rejectFailed?.includes(stageId)) {
        throw new StageActionFailedError('STRICT STAGE FAKE: reject confirmed failure');
      }
      return { stageId };
    }
  };

  return {
    ...boundary,
    calls,
    publishedStageIds,
    totalWriteCalls(): number {
      return calls.publish.length + calls.publishDirect.length;
    }
  };
}

export interface StrictRegistryConfig {
  metadata?: Readonly<Record<string, RegistryVersionMetadata>>;
  defaultMetadata?: RegistryVersionMetadata;
  /** Tarball hex digest per package or `package@version` key. */
  tarballHex?: Readonly<Record<string, string>>;
  defaultTarballHex?: string;
  /** Package names whose reads throw RegistryReadUnavailableError. */
  unavailableFor?: readonly string[];
}

export interface StrictRegistryBoundary extends RegistryBoundary {
  calls: { metadata: string[]; tarball: Array<{ packageName: string; version: string }> };
}

export function createStrictRegistryBoundary(config: StrictRegistryConfig = {}): StrictRegistryBoundary {
  const calls: StrictRegistryBoundary['calls'] = { metadata: [], tarball: [] };

  const isUnavailable = (packageName: string): boolean => config.unavailableFor?.includes(packageName) === true;

  return {
    calls,
    versionMetadata(packageName: string): RegistryVersionMetadata {
      assertArgsClean([packageName], 'registry metadata');
      calls.metadata.push(packageName);
      if (isUnavailable(packageName)) throw new RegistryReadUnavailableError('STRICT REGISTRY FAKE: version metadata read unavailable');
      const metadata = config.metadata?.[packageName] ?? config.defaultMetadata;
      if (metadata === undefined) {
        throw new Error(`STRICT REGISTRY FAKE: no metadata configured for ${packageName}`);
      }
      return metadata;
    },
    tarballSha256(packageName: string, version: string): string {
      assertArgsClean([packageName, version], 'registry tarball');
      calls.tarball.push({ packageName, version });
      if (isUnavailable(packageName)) throw new RegistryReadUnavailableError('STRICT REGISTRY FAKE: tarball read-back unavailable');
      const hex = config.tarballHex?.[`${packageName}@${version}`]
        ?? config.tarballHex?.[packageName]
        ?? config.defaultTarballHex;
      if (hex === undefined || !SHA256_HEX_PATTERN.test(hex)) {
        throw new Error(`STRICT REGISTRY FAKE: no usable tarball digest configured for ${packageName}@${version}`);
      }
      return hex;
    }
  };
}

/** Deterministic injectable workflow clock. */
export class FakeStageClock implements StageWorkflowClock {
  private currentMs: number;

  public constructor(startMs = 1_760_000_000_000) {
    this.currentMs = startMs;
  }

  public now(): Date {
    return new Date(this.currentMs);
  }

  public advance(ms: number): void {
    this.currentMs += ms;
  }
}
