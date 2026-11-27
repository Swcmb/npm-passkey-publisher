// SPDX-License-Identifier: GPL-3.0-or-later
import { assertCandidateClean, verifyCandidateAgainstApproval, type FrozenCandidate } from './candidate.js';
import { EXIT_CODES } from './exit-codes.js';
import { evaluatePublishPathEvidence, type PublishPathEvidence } from './evidence-gate.js';
import { containsSecret, redact } from './redact.js';
import { evaluatePlaceholderEvidence, type PlaceholderConsequenceEvidence } from './placeholder-evidence.js';
import type { FsBoundary } from './preflight-boundaries.js';
import {
  RegistryReadUnavailableError,
  StageActionFailedError,
  StageActionUnavailableError,
  type RegistryBoundary,
  type StageApprovalRecord,
  type StageBoundary,
  type StageWorkflowClock
} from './stage-boundaries.js';

/**
 * FR-12/FR-17/FR-18/FR-22 Stage-first stateful workflow core. PURE: every
 * side effect flows through injected boundaries (StageBoundary, RegistryBoundary,
 * FsBoundary, StageWorkflowClock) and the T-12 evidence gate + frozen-candidate
 * handle. No real npm stage/publish, network, or Registry access happens here —
 * real actions remain MANUAL gates outside automated runs.
 *
 * State semantics (T-11 alignment):
 * - publish success without approval yet → AWAITING_APPROVAL (exit 4: the next
 *   required action is the explicit user approval of ONE Stage ID);
 * - unavailable post-write read-back → UNKNOWN_OUTCOME (exit 4; reconcile
 *   before any retry; no automatic retry);
 * - confirmed digest/version/dist-tag mismatch → POSTCONDITION_MISMATCH
 *   (exit 3; no automatic retry, rollback, or republish; user-directed
 *   remediation only);
 * - gate failures before any write → BLOCKED_BY_POLICY (exit 3);
 * - confirmed pre-write native failure → FAILED (exit 1);
 * - missing/invalid inputs → USAGE_REJECTED (exit 2).
 */

export const STAGE_WORKFLOW_RESULT_STATES = Object.freeze([
  'AWAITING_APPROVAL',
  'REJECTED',
  'SUCCEEDED',
  'FAILED',
  'NEEDS_USER_ACTION',
  'BLOCKED_BY_POLICY',
  'UNKNOWN_OUTCOME',
  'POSTCONDITION_MISMATCH',
  'USAGE_REJECTED'
] as const);

export type StageWorkflowResultState = (typeof STAGE_WORKFLOW_RESULT_STATES)[number];

const EXIT_FOR_STATE: Readonly<Record<StageWorkflowResultState, number>> = Object.freeze({
  AWAITING_APPROVAL: EXIT_CODES.userActionRequired,
  REJECTED: EXIT_CODES.success,
  SUCCEEDED: EXIT_CODES.success,
  FAILED: EXIT_CODES.operationalFailure,
  NEEDS_USER_ACTION: EXIT_CODES.userActionRequired,
  BLOCKED_BY_POLICY: EXIT_CODES.policyBlock,
  UNKNOWN_OUTCOME: EXIT_CODES.userActionRequired,
  POSTCONDITION_MISMATCH: EXIT_CODES.policyBlock,
  USAGE_REJECTED: EXIT_CODES.usageError
});

/** FR-18: browser-based website bulk approval is experimental only and unsupported here. */
export const BULK_APPROVAL_STATUS = 'experimental-only-unsupported';

export interface StageWorkflowStep {
  step: string;
  detail: string;
}

export interface StageWorkflowResult {
  state: StageWorkflowResultState;
  exitCode: number;
  message: string;
  stageId?: string;
  approvalRecord?: StageApprovalRecord;
  audit: readonly StageWorkflowStep[];
}

export interface StageWorkflowContext {
  runId: string;
  packageName: string;
  packageVersion: string;
  registryUrl: string;
  account: string;
  targetNpmVersion: string;
  manifestHash: string;
  candidate: FrozenCandidate;
  approvedDigest: string;
  boundaries: {
    stage: StageBoundary;
    registry: RegistryBoundary;
    fs: FsBoundary;
    clock: StageWorkflowClock;
  };
}

export interface StagePublishWorkflowRequest extends StageWorkflowContext {
  path: 'stage-first' | 'direct-first';
  firstStagePublish: boolean;
  publishPathEvidence: readonly PublishPathEvidence[];
  placeholderEvidence?: readonly PlaceholderConsequenceEvidence[];
  confirmations?: {
    placeholderConsequence?: boolean;
    directRisk?: boolean;
  };
}

export interface StageApproveWorkflowRequest extends StageWorkflowContext {
  stageId: string;
  confirmations?: {
    approvalSummary?: boolean;
  };
  expectedDistTag?: string;
}

export interface StageRejectWorkflowRequest {
  stageId: string;
  confirmations?: {
    rejectDestructive?: boolean;
  };
  boundaries: {
    stage: StageBoundary;
    clock: StageWorkflowClock;
  };
}

interface GateFailure {
  state: StageWorkflowResultState;
  message: string;
}

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

function normalizeDigest(value: string): string | undefined {
  const hex = value.startsWith('sha256:') ? value.slice('sha256:'.length) : value;
  return SHA256_HEX_PATTERN.test(hex) ? `sha256:${hex}` : undefined;
}

/**
 * Field gate: sentinel-bearing values fail closed (policy block, exit 3);
 * missing/empty/non-string values are usage errors (exit 2). Applied BEFORE
 * any boundary call, so sentinels can never reach a boundary.
 */
function validateStringFields(fields: Readonly<Record<string, unknown>>): GateFailure | undefined {
  for (const [field, value] of Object.entries(fields)) {
    if (typeof value !== 'string' || value.length === 0) {
      return {
        state: 'USAGE_REJECTED',
        message: `STAGE WORKFLOW REJECTED: field=${field} must be a non-empty string`
      };
    }
    if (containsSecret(value)) {
      return {
        state: 'BLOCKED_BY_POLICY',
        message: `STAGE WORKFLOW BLOCKED: field=${field} contains a secret sentinel [REDACTED]`
      };
    }
  }
  return undefined;
}

function requireSingleStageId(stageId: unknown): GateFailure | undefined {
  if (typeof stageId !== 'string' || stageId.length === 0) {
    return {
      state: 'USAGE_REJECTED',
      message: `STAGE WORKFLOW REJECTED: field=stageId must be exactly one Stage ID string; approval and rejection operate per Stage ID and bulk approval is ${BULK_APPROVAL_STATUS}`
    };
  }
  if (containsSecret(stageId)) {
    return {
      state: 'BLOCKED_BY_POLICY',
      message: 'STAGE WORKFLOW BLOCKED: field=stageId contains a secret sentinel [REDACTED]'
    };
  }
  return undefined;
}

function verifyFrozenCandidateBound(context: StageWorkflowContext): GateFailure | undefined {
  if (context.candidate === undefined || typeof context.candidate !== 'object') {
    return { state: 'USAGE_REJECTED', message: 'STAGE WORKFLOW REJECTED: field=candidate must be the frozen candidate handle' };
  }
  const binding = verifyCandidateAgainstApproval(context.candidate, context.approvedDigest, context.boundaries.fs);
  if (!binding.ok) return { state: 'BLOCKED_BY_POLICY', message: binding.error };
  const clean = assertCandidateClean(context.candidate);
  if (!clean.ok) return { state: 'BLOCKED_BY_POLICY', message: clean.error };
  return undefined;
}

type RegistryPostcondition =
  | { ok: true }
  | { ok: false; state: 'UNKNOWN_OUTCOME' | 'POSTCONDITION_MISMATCH'; message: string };

/**
 * FR-22 registry postconditions: tarball SHA-256 must match the approved
 * digest, then the final version and dist-tag must match. An unavailable
 * read stays UNKNOWN_OUTCOME (never success); a confirmed mismatch is
 * POSTCONDITION_MISMATCH (never success or a retryable failure).
 */
function verifyRegistryPostconditions(
  registry: RegistryBoundary,
  packageName: string,
  packageVersion: string,
  approvedDigest: string,
  expectedDistTag: string
): RegistryPostcondition {
  let version: string | undefined;
  let distTags: Readonly<Record<string, string>> | undefined;
  try {
    const metadata = registry.versionMetadata(packageName);
    version = metadata.version;
    distTags = metadata.distTags;
  } catch (error) {
    if (error instanceof RegistryReadUnavailableError) {
      return {
        ok: false,
        state: 'UNKNOWN_OUTCOME',
        message: 'UNKNOWN OUTCOME: registry version metadata read-back is unavailable after a possible publish; the outcome is unresolved; reconcile before any retry; no automatic retry'
      };
    }
    return {
      ok: false,
      state: 'UNKNOWN_OUTCOME',
      message: `UNKNOWN OUTCOME: registry version metadata read-back failed unexpectedly (${redact(error instanceof Error ? error.message : String(error))}); reconcile before any retry; no automatic retry`
    };
  }

  let digest: string | undefined;
  try {
    digest = normalizeDigest(registry.tarballSha256(packageName, packageVersion));
  } catch (error) {
    if (error instanceof RegistryReadUnavailableError) {
      return {
        ok: false,
        state: 'UNKNOWN_OUTCOME',
        message: 'UNKNOWN OUTCOME: registry tarball read-back is unavailable after a possible publish; the outcome is unresolved; reconcile before any retry; no automatic retry'
      };
    }
    return {
      ok: false,
      state: 'UNKNOWN_OUTCOME',
      message: `UNKNOWN OUTCOME: registry tarball read-back failed unexpectedly (${redact(error instanceof Error ? error.message : String(error))}); reconcile before any retry; no automatic retry`
    };
  }
  if (digest === undefined) {
    return {
      ok: false,
      state: 'UNKNOWN_OUTCOME',
      message: 'UNKNOWN OUTCOME: registry tarball read-back returned no usable digest; reconcile before any retry; no automatic retry'
    };
  }
  if (digest !== approvedDigest) {
    return {
      ok: false,
      state: 'POSTCONDITION_MISMATCH',
      message: `POSTCONDITION MISMATCH: registry tarball digest ${digest} differs from the approved digest ${approvedDigest}; no automatic retry, rollback, or republish; user-directed remediation only`
    };
  }
  if (version !== packageVersion) {
    return {
      ok: false,
      state: 'POSTCONDITION_MISMATCH',
      message: `POSTCONDITION MISMATCH: registry final version ${redact(version ?? 'unavailable')} differs from the approved version ${redact(packageVersion)}; no automatic retry, rollback, or republish; user-directed remediation only`
    };
  }
  const tagged = distTags?.[expectedDistTag];
  if (tagged === undefined || tagged !== packageVersion) {
    return {
      ok: false,
      state: 'POSTCONDITION_MISMATCH',
      message: `POSTCONDITION MISMATCH: registry dist-tag ${redact(expectedDistTag)} does not point at the approved version ${redact(packageVersion)}; no automatic retry, rollback, or republish; user-directed remediation only`
    };
  }
  return { ok: true };
}

/**
 * Staged-artifact read-back gate: compare the read-back digest with the
 * approved digest BEFORE approval. Unavailable → UNKNOWN_OUTCOME (no
 * approval); confirmed mismatch → POSTCONDITION_MISMATCH (no approval).
 */
function readBackStageArtifact(
  stage: StageBoundary,
  stageId: string,
  approvedDigest: string
): { ok: true; digest: string } | { ok: false; state: 'UNKNOWN_OUTCOME' | 'POSTCONDITION_MISMATCH'; message: string } {
  let digest: string | undefined;
  try {
    digest = normalizeDigest(stage.readArtifactDigest(stageId));
  } catch (error) {
    if (error instanceof StageActionUnavailableError) {
      return {
        ok: false,
        state: 'UNKNOWN_OUTCOME',
        message: 'UNKNOWN OUTCOME: staged-artifact read-back is unavailable; the staged content cannot be confirmed; reconcile before any retry; no automatic retry'
      };
    }
    return {
      ok: false,
      state: 'UNKNOWN_OUTCOME',
      message: `UNKNOWN OUTCOME: staged-artifact read-back failed unexpectedly (${redact(error instanceof Error ? error.message : String(error))}); reconcile before any retry; no automatic retry`
    };
  }
  if (digest === undefined) {
    return {
      ok: false,
      state: 'UNKNOWN_OUTCOME',
      message: 'UNKNOWN OUTCOME: staged-artifact read-back returned no usable digest; reconcile before any retry; no automatic retry'
    };
  }
  if (digest !== approvedDigest) {
    return {
      ok: false,
      state: 'POSTCONDITION_MISMATCH',
      message: `POSTCONDITION MISMATCH: staged artifact digest ${digest} differs from the approved digest ${approvedDigest}; approval blocked; no automatic retry, rollback, or republish; user-directed remediation only`
    };
  }
  return { ok: true, digest };
}

function buildResult(
  state: StageWorkflowResultState,
  message: string,
  audit: readonly StageWorkflowStep[],
  extra: { stageId?: string; approvalRecord?: StageApprovalRecord } = {}
): StageWorkflowResult {
  return {
    state,
    exitCode: EXIT_FOR_STATE[state],
    message: redact(message),
    audit,
    ...(extra.stageId === undefined ? {} : { stageId: extra.stageId }),
    ...(extra.approvalRecord === undefined ? {} : { approvalRecord: extra.approvalRecord })
  };
}

export function runStagePublishWorkflow(request: StagePublishWorkflowRequest): StageWorkflowResult {
  const audit: StageWorkflowStep[] = [];
  const step = (name: string, detail: string): void => {
    audit.push({ step: name, detail: redact(detail) });
  };
  const stop = (state: StageWorkflowResultState, message: string): StageWorkflowResult => (
    buildResult(state, message, audit)
  );

  if (request.path !== 'stage-first' && request.path !== 'direct-first') {
    return stop('USAGE_REJECTED', 'STAGE WORKFLOW REJECTED: field=path must be "stage-first" or "direct-first"');
  }

  const fieldFailure = validateStringFields({
    runId: request.runId,
    packageName: request.packageName,
    packageVersion: request.packageVersion,
    registryUrl: request.registryUrl,
    account: request.account,
    targetNpmVersion: request.targetNpmVersion,
    manifestHash: request.manifestHash,
    approvedDigest: request.approvedDigest
  });
  if (fieldFailure) return stop(fieldFailure.state, fieldFailure.message);

  const candidateFailure = verifyFrozenCandidateBound(request);
  if (candidateFailure) return stop(candidateFailure.state, candidateFailure.message);
  step(
    'CANDIDATE_VERIFIED',
    `frozen candidate ${request.candidate.artifactPath} re-hashed to ${request.candidate.digest} matching the approved digest`
  );

  const gate = evaluatePublishPathEvidence(
    request.publishPathEvidence,
    request.path === 'direct-first' ? 'direct' : 'stage',
    request.targetNpmVersion
  );
  if (!gate.ok) return stop('BLOCKED_BY_POLICY', gate.error);
  step(
    'PUBLISH_PATH_VERIFIED',
    `publish-path evidence verified for npm ${request.targetNpmVersion} (${request.path})`
  );

  if (request.path === 'direct-first') {
    if (request.confirmations?.directRisk !== true) {
      return stop(
        'NEEDS_USER_ACTION',
        'DIRECT-FIRST REQUIRES USER ACTION: the direct-first path is disabled by default and requires a separate explicit mode choice plus an explicit risk confirmation before any write; no write was performed'
      );
    }
    step('DIRECT_RISK_CONFIRMED', 'separate direct-first mode choice and risk confirmation recorded');
  }

  if (request.path === 'stage-first' && request.firstStagePublish) {
    const placeholder = evaluatePlaceholderEvidence(request.placeholderEvidence, request.targetNpmVersion);
    if (!placeholder.ok) {
      return stop(
        placeholder.exitCode === EXIT_CODES.policyBlock ? 'BLOCKED_BY_POLICY' : 'NEEDS_USER_ACTION',
        placeholder.error
      );
    }
    if (request.confirmations?.placeholderConsequence !== true) {
      return stop(
        'NEEDS_USER_ACTION',
        `PLACEHOLDER CONSEQUENCE CONFIRMATION REQUIRED: the verified consequence from ${placeholder.evidence.evidenceSource} is: ${placeholder.evidence.consequence}. Confirm explicitly (confirmations.placeholderConsequence=true) to proceed with the first Stage write; no write was performed`
      );
    }
    step(
      'PLACEHOLDER_CONSEQUENCE_CONFIRMED',
      `first-Stage-write consequence presented verbatim from evidence ${placeholder.evidence.evidenceSource} and explicitly confirmed`
    );
  }

  let stageId: string | undefined;
  try {
    if (request.path === 'direct-first') {
      const direct = request.boundaries.stage.publishDirect({
        runId: request.runId,
        packageName: request.packageName,
        packageVersion: request.packageVersion,
        artifactPath: request.candidate.artifactPath,
        registryUrl: request.registryUrl,
        account: request.account
      });
      if (direct.packageName !== request.packageName || direct.packageVersion !== request.packageVersion) {
        return stop(
          'UNKNOWN_OUTCOME',
          'UNKNOWN OUTCOME: the native publish result could not be verified after a possible write; reconcile before any retry; no automatic retry'
        );
      }
    } else {
      const published = request.boundaries.stage.publish({
        runId: request.runId,
        packageName: request.packageName,
        packageVersion: request.packageVersion,
        artifactPath: request.candidate.artifactPath,
        registryUrl: request.registryUrl,
        account: request.account
      });
      if (typeof published.stageId !== 'string' || published.stageId.length === 0) {
        return stop(
          'UNKNOWN_OUTCOME',
          'UNKNOWN OUTCOME: the native Stage publish result carried no verifiable Stage ID after a possible write; reconcile before any retry; no automatic retry'
        );
      }
      stageId = published.stageId;
    }
  } catch (error) {
    if (error instanceof StageActionUnavailableError) {
      return stop(
        'UNKNOWN_OUTCOME',
        `UNKNOWN OUTCOME: ${redact(error.message)}; the outcome is unresolved; reconcile before any retry; no automatic retry`
      );
    }
    if (error instanceof StageActionFailedError) {
      return stop('FAILED', `STAGE WRITE FAILED: ${redact(error.message)}`);
    }
    return stop(
      'UNKNOWN_OUTCOME',
      `UNKNOWN OUTCOME: the native write crashed after a possible write (${redact(error instanceof Error ? error.message : String(error))}); reconcile before any retry; no automatic retry`
    );
  }
  step(
    'WRITE_EXECUTED',
    request.path === 'direct-first'
      ? `native direct publish executed with the frozen package-spec ${request.candidate.artifactPath}`
      : `native Stage publish executed with the frozen package-spec ${request.candidate.artifactPath}; Stage ID ${stageId}`
  );

  if (request.path === 'direct-first') {
    const post = verifyRegistryPostconditions(
      request.boundaries.registry,
      request.packageName,
      request.packageVersion,
      request.candidate.digest,
      'latest'
    );
    if (!post.ok) return stop(post.state, post.message);
    step(
      'REGISTRY_POSTCONDITIONS_VERIFIED',
      `registry tarball digest matches the approved digest; final version ${request.packageVersion} and dist-tag latest verified`
    );
    return buildResult(
      'SUCCEEDED',
      'DIRECT PUBLISH VERIFIED: registry tarball SHA-256 matches the approved digest and the final version and dist-tag were verified',
      audit
    );
  }

  const stageReadBack = readBackStageArtifact(
    request.boundaries.stage,
    stageId as string,
    request.candidate.digest
  );
  if (!stageReadBack.ok) {
    return buildResult(stageReadBack.state, stageReadBack.message, audit, { stageId });
  }
  step(
    'STAGE_ARTIFACT_VERIFIED',
    `staged artifact read-back digest ${stageReadBack.digest} matches the approved digest`
  );

  const approvalRecord: StageApprovalRecord = {
    packageName: request.packageName,
    packageVersion: request.packageVersion,
    stageId: stageId as string,
    tarballHash: request.candidate.digest,
    targetAccount: request.account,
    manifestHash: request.manifestHash
  };
  return buildResult(
    'AWAITING_APPROVAL',
    `STAGE PUBLISH COMPLETED: Stage ID ${stageId} holds the staged artifact whose read-back digest matches the approved digest; approval of this one Stage ID is pending and bulk approval is ${BULK_APPROVAL_STATUS}; re-run approve with the explicit approval-summary confirmation`,
    audit,
    { stageId, approvalRecord }
  );
}

export function runStageApproveWorkflow(request: StageApproveWorkflowRequest): StageWorkflowResult {
  const audit: StageWorkflowStep[] = [];
  const step = (name: string, detail: string): void => {
    audit.push({ step: name, detail: redact(detail) });
  };
  const stop = (state: StageWorkflowResultState, message: string): StageWorkflowResult => (
    buildResult(state, message, audit)
  );

  const stageIdFailure = requireSingleStageId(request.stageId);
  if (stageIdFailure) return stop(stageIdFailure.state, stageIdFailure.message);
  const stageId = request.stageId;

  const fieldFailure = validateStringFields({
    runId: request.runId,
    packageName: request.packageName,
    packageVersion: request.packageVersion,
    registryUrl: request.registryUrl,
    account: request.account,
    targetNpmVersion: request.targetNpmVersion,
    manifestHash: request.manifestHash,
    approvedDigest: request.approvedDigest
  });
  if (fieldFailure) return stop(fieldFailure.state, fieldFailure.message);

  const candidateFailure = verifyFrozenCandidateBound(request);
  if (candidateFailure) return stop(candidateFailure.state, candidateFailure.message);
  step(
    'CANDIDATE_VERIFIED',
    `frozen candidate ${request.candidate.artifactPath} re-hashed to ${request.candidate.digest} matching the approved digest`
  );

  const stageReadBack = readBackStageArtifact(request.boundaries.stage, stageId, request.candidate.digest);
  if (!stageReadBack.ok) return stop(stageReadBack.state, stageReadBack.message);
  step(
    'STAGE_ARTIFACT_VERIFIED',
    `staged artifact read-back digest ${stageReadBack.digest} matches the approved digest`
  );

  const approvalRecord: StageApprovalRecord = {
    packageName: request.packageName,
    packageVersion: request.packageVersion,
    stageId,
    tarballHash: request.candidate.digest,
    targetAccount: request.account,
    manifestHash: request.manifestHash
  };
  if (request.confirmations?.approvalSummary !== true) {
    return buildResult(
      'NEEDS_USER_ACTION',
      'APPROVAL CONFIRMATION REQUIRED: package='
        + `${redact(approvalRecord.packageName)}; version=${redact(approvalRecord.packageVersion)}; stageId=${redact(approvalRecord.stageId)}; `
        + `tarballHash=${redact(approvalRecord.tarballHash)}; targetAccount=${redact(approvalRecord.targetAccount)}; `
        + `manifestHash=${redact(approvalRecord.manifestHash)}. Re-run approve with confirmations.approvalSummary=true; no approval was performed and bulk approval is ${BULK_APPROVAL_STATUS}`,
      audit,
      { stageId, approvalRecord }
    );
  }

  try {
    const approved = request.boundaries.stage.approve(stageId, approvalRecord);
    if (typeof approved.stageId !== 'string' || approved.stageId !== stageId) {
      return stop(
        'UNKNOWN_OUTCOME',
        'UNKNOWN OUTCOME: the approval result could not be verified after a possible write; reconcile before any retry; no automatic retry'
      );
    }
  } catch (error) {
    if (error instanceof StageActionUnavailableError) {
      return stop(
        'UNKNOWN_OUTCOME',
        `UNKNOWN OUTCOME: ${redact(error.message)}; reconcile before any retry; no automatic retry`
      );
    }
    if (error instanceof StageActionFailedError) {
      return stop('FAILED', `APPROVAL FAILED: ${redact(error.message)}`);
    }
    return stop(
      'UNKNOWN_OUTCOME',
      `UNKNOWN OUTCOME: the approval crashed after a possible write (${redact(error instanceof Error ? error.message : String(error))}); reconcile before any retry; no automatic retry`
    );
  }
  step('STAGE_APPROVED', `Stage ID ${stageId} approved with the full confirmation record`);

  const expectedDistTag = request.expectedDistTag ?? 'latest';
  const post = verifyRegistryPostconditions(
    request.boundaries.registry,
    request.packageName,
    request.packageVersion,
    request.candidate.digest,
    expectedDistTag
  );
  if (!post.ok) return stop(post.state, post.message);
  step(
    'REGISTRY_POSTCONDITIONS_VERIFIED',
    `registry tarball digest matches the approved digest; final version ${request.packageVersion} and dist-tag ${expectedDistTag} verified`
  );

  return buildResult(
    'SUCCEEDED',
    `STAGE PUBLISH APPROVED AND VERIFIED: Stage ID ${stageId} approved and the registry tarball SHA-256 matches the approved digest with the final version and dist-tag verified`,
    audit,
    { stageId, approvalRecord }
  );
}

export function runStageRejectWorkflow(request: StageRejectWorkflowRequest): StageWorkflowResult {
  const audit: StageWorkflowStep[] = [];
  const step = (name: string, detail: string): void => {
    audit.push({ step: name, detail: redact(detail) });
  };
  const stop = (state: StageWorkflowResultState, message: string): StageWorkflowResult => (
    buildResult(state, message, audit)
  );

  const stageIdFailure = requireSingleStageId(request.stageId);
  if (stageIdFailure) return stop(stageIdFailure.state, stageIdFailure.message);
  const stageId = request.stageId;

  if (request.confirmations?.rejectDestructive !== true) {
    return stop(
      'NEEDS_USER_ACTION',
      `REJECT REQUIRES ITS OWN DESTRUCTIVE-ACTION CONFIRMATION: rejecting Stage ID ${stageId} discards the staged publish and cannot be undone; re-run reject with confirmations.rejectDestructive=true; no rejection was performed`
    );
  }

  try {
    const rejected = request.boundaries.stage.reject(stageId);
    if (typeof rejected.stageId !== 'string' || rejected.stageId !== stageId) {
      return stop(
        'UNKNOWN_OUTCOME',
        'UNKNOWN OUTCOME: the rejection result could not be verified after a possible write; reconcile before any retry; no automatic retry'
      );
    }
  } catch (error) {
    if (error instanceof StageActionUnavailableError) {
      return stop(
        'UNKNOWN_OUTCOME',
        `UNKNOWN OUTCOME: ${redact(error.message)}; reconcile before any retry; no automatic retry`
      );
    }
    if (error instanceof StageActionFailedError) {
      return stop('FAILED', `REJECTION FAILED: ${redact(error.message)}`);
    }
    return stop(
      'UNKNOWN_OUTCOME',
      `UNKNOWN OUTCOME: the rejection crashed after a possible write (${redact(error instanceof Error ? error.message : String(error))}); reconcile before any retry; no automatic retry`
    );
  }
  step('STAGE_REJECTED', `Stage ID ${stageId} rejected via its own destructive confirmation`);

  return buildResult(
    'REJECTED',
    `STAGE REJECTED: Stage ID ${stageId} was rejected through its own destructive confirmation and the result was verified`,
    audit,
    { stageId }
  );
}
