// SPDX-License-Identifier: GPL-3.0-or-later
import { EXIT_CODES } from './exit-codes.js';
import { containsSecret, redact } from './redact.js';
import { evaluateTrustDeadlineEvidence, type TrustDeadlineEvidence } from './trust-evidence.js';
import {
  TrustActionFailedError,
  TrustActionUnavailableError,
  type RepositoryWorkflowIdentity,
  type TrustBoundary,
  type TrustEntry,
  type TrustPreflightRecord,
  type TrustWorkflowClock,
  type WritePermission
} from './trust-boundaries.js';

/**
 * FR-19/AC-14 conservative Trusted Publisher workflow core. PURE: every side
 * effect flows through the injected TrustBoundary and clock; NO real npm
 * trust call, network, or Registry access happens here. Real Trust
 * mutation/discovery remains a MANUAL gate outside automated runs.
 *
 * Result-state semantics:
 * - read-only discovery completed → LISTED / VERIFIED (exit 0; findings are
 *   displayed read-only, including multiple/conflicting entries);
 * - unparseable verify shape or any preflight mismatch → BLOCKED_BY_POLICY
 *   (exit 3; automatic mutation stopped);
 * - multiple Trust entries or CLI/site capability mismatch → CONFLICT_STOP
 *   (exit 3: conflicts are policy/security blocks; read-only findings
 *   displayed and automatic mutation stopped);
 * - confirmed pre-write native failure → FAILED (exit 1);
 * - unavailable outcome after a possible write → UNKNOWN_OUTCOME (exit 4;
 *   reconcile before any retry; no automatic retry);
 * - missing/invalid inputs, missing explicit stage-only permission, or
 *   missing destructive confirmation → USAGE_REJECTED (exit 2).
 *
 * Stage-only (FR-19): apply requires the EXPLICIT request value
 * trustPermission='stage-only' plus an explicit stageOnlyTrust confirmation.
 * `--allow-publish` (or any flag at all) is NEVER implied or generated; the
 * generated argument vector is positional-only per the catalogued
 * `npm trust apply <package> <repository> <workflow>` shape and is exposed on
 * every apply result for inspection.
 *
 * Existing Trust (FR-19): the tool MUST NOT overwrite existing Trust — a
 * preflight that finds any existing entry blocks apply for that package — and
 * MUST NOT revoke existing Trust, so automated revoke can never mutate: with
 * entries present it is blocked ("MUST NOT revoke existing Trust"), with zero
 * entries there is nothing to revoke. Real revoke is a MANUAL gate.
 *
 * Deadline rule (FR-19): the claimed two-day first-success window is
 * UNVERIFIED. By default no deadline is shown, stored, or enforced anywhere in
 * any result; a deadline is displayed only when requestDeadlineDisplay is set
 * AND versioned official policy evidence passes the T-14 deadline evidence
 * gate (real evidence collection is a MANUAL gate).
 *
 * T-11 alignment (no double-throttle): the >= 2s per-package trust spacing is
 * owned EXCLUSIVELY by the T-11 BatchScheduler (scheduler.ts trust anchors +
 * scheduler-store trust_configs). These standalone trust workflows perform NO
 * spacing of their own — they never sleep, never record trust anchors, and
 * never import the scheduler store — so they cannot introduce a second,
 * conflicting throttle. Do NOT route the same trust operation through both
 * the scheduler and these workflows; through the scheduler the anchors apply,
 * standalone no scheduler state is touched at all.
 */

export const TRUST_WORKFLOW_RESULT_STATES = Object.freeze([
  'LISTED',
  'VERIFIED',
  'SUCCEEDED',
  'CONFLICT_STOP',
  'BLOCKED_BY_POLICY',
  'FAILED',
  'NEEDS_USER_ACTION',
  'UNKNOWN_OUTCOME',
  'USAGE_REJECTED'
] as const);

export type TrustWorkflowResultState = (typeof TRUST_WORKFLOW_RESULT_STATES)[number];

const EXIT_FOR_STATE: Readonly<Record<TrustWorkflowResultState, number>> = Object.freeze({
  LISTED: EXIT_CODES.success,
  VERIFIED: EXIT_CODES.success,
  SUCCEEDED: EXIT_CODES.success,
  CONFLICT_STOP: EXIT_CODES.policyBlock,
  BLOCKED_BY_POLICY: EXIT_CODES.policyBlock,
  FAILED: EXIT_CODES.operationalFailure,
  NEEDS_USER_ACTION: EXIT_CODES.userActionRequired,
  UNKNOWN_OUTCOME: EXIT_CODES.userActionRequired,
  USAGE_REJECTED: EXIT_CODES.usageError
});

export interface TrustWorkflowStep {
  step: string;
  detail: string;
}

export interface TrustDeadlineDisplay {
  text: string;
  evidenceSource: string;
  npmVersion: string;
}

export interface TrustWorkflowResult {
  state: TrustWorkflowResultState;
  exitCode: number;
  message: string;
  /** Read-only discovered/verified Trust entries. */
  entries?: readonly TrustEntry[];
  /** Read-only findings, including conflict findings for multiple entries. */
  findings?: readonly string[];
  /** True when discovered conflicts make automatic mutation blocked. */
  mutationBlocked?: boolean;
  /** The generated native argument vector, exposed for inspection (AC-14). */
  generatedArguments?: readonly string[];
  /** What was verified immediately before a mutation. */
  verified?: TrustPreflightRecord;
  /** Present ONLY when verified official deadline evidence passed the gate. */
  deadline?: TrustDeadlineDisplay;
  audit: readonly TrustWorkflowStep[];
}

export interface TrustWorkflowContext {
  packageName: string;
  account: string;
  boundaries: {
    trust: TrustBoundary;
    clock: TrustWorkflowClock;
  };
}

export interface TrustListWorkflowRequest {
  account: string;
  packageName?: string;
  boundaries: {
    trust: TrustBoundary;
    clock: TrustWorkflowClock;
  };
}

export type TrustVerifyWorkflowRequest = TrustWorkflowContext;

export interface TrustApplyWorkflowRequest extends TrustWorkflowContext {
  repository: string;
  workflow: string;
  /** Must be the EXPLICIT value 'stage-only'; publish permission is never implied. */
  trustPermission: 'stage-only' | (string & {});
  confirmations?: {
    stageOnlyTrust?: boolean;
  };
  deadlineEvidence?: readonly TrustDeadlineEvidence[];
  requestDeadlineDisplay?: boolean;
}

export interface TrustRevokeWorkflowRequest extends TrustWorkflowContext {
  confirmations?: {
    revokeDestructive?: boolean;
  };
}

interface GateFailure {
  state: TrustWorkflowResultState;
  message: string;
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
        message: `TRUST WORKFLOW REJECTED: field=${field} must be a non-empty string`
      };
    }
    if (containsSecret(value)) {
      return {
        state: 'BLOCKED_BY_POLICY',
        message: `TRUST WORKFLOW BLOCKED: field=${field} contains a secret sentinel [REDACTED]`
      };
    }
  }
  return undefined;
}

function buildResult(
  state: TrustWorkflowResultState,
  message: string,
  audit: readonly TrustWorkflowStep[],
  extra: {
    entries?: readonly TrustEntry[];
    findings?: readonly string[];
    mutationBlocked?: boolean;
    generatedArguments?: readonly string[];
    verified?: TrustPreflightRecord;
    deadline?: TrustDeadlineDisplay;
  } = {}
): TrustWorkflowResult {
  return {
    state,
    exitCode: EXIT_FOR_STATE[state],
    message: redact(message),
    audit,
    ...(extra.entries === undefined ? {} : { entries: extra.entries }),
    ...(extra.findings === undefined ? {} : { findings: extra.findings }),
    ...(extra.mutationBlocked === undefined ? {} : { mutationBlocked: extra.mutationBlocked }),
    ...(extra.generatedArguments === undefined ? {} : { generatedArguments: extra.generatedArguments }),
    ...(extra.verified === undefined ? {} : { verified: extra.verified }),
    ...(extra.deadline === undefined ? {} : { deadline: extra.deadline })
  };
}

/** Read-only preflight failure: conservative stop, no mutation is attempted. */
function preflightBlocked(message: string): GateFailure {
  return { state: 'BLOCKED_BY_POLICY', message };
}

interface CapabilitySnapshot {
  npmVersion: string;
  packageExists: boolean;
  twoFactorEnabled: boolean;
  writePermission: WritePermission;
  identity: RepositoryWorkflowIdentity;
  cliTrustSupported: boolean;
  siteTrustSupported: boolean;
}

/**
 * Read-only capability preflight (FR-19): npm version, package existence,
 * account 2FA state, write permission, and repository/workflow identity.
 * Every query failure is a conservative policy stop; capability mismatch
 * between the CLI and the site is a CONFLICT_STOP.
 */
function runCapabilityPreflight(
  trust: TrustBoundary,
  packageName: string,
  account: string,
  audit: TrustWorkflowStep[]
): { ok: true; snapshot: CapabilitySnapshot } | { ok: false; failure: GateFailure } {
  const step = (name: string, detail: string): void => {
    audit.push({ step: name, detail: redact(detail) });
  };

  let npmVersion: string;
  try {
    npmVersion = trust.npmVersion();
    step('preflight:npm-version', `npm version reported: ${redact(npmVersion)}`);
    if (typeof npmVersion !== 'string' || npmVersion.length === 0) {
      return { ok: false, failure: preflightBlocked('PREFLIGHT BLOCKED: npm version is unavailable; capability cannot be verified') };
    }
  } catch (error) {
    return {
      ok: false,
      failure: preflightBlocked(`PREFLIGHT BLOCKED: npm version query failed unexpectedly (${error instanceof Error ? error.message : String(error)})`)
    };
  }

  try {
    const packageExists = trust.packageExists(packageName);
    step('preflight:package-existence', `package ${redact(packageName)} exists: ${String(packageExists)}`);
    if (packageExists !== true) {
      return { ok: false, failure: preflightBlocked(`PREFLIGHT BLOCKED: package ${redact(packageName)} does not exist on the registry`) };
    }
  } catch (error) {
    return {
      ok: false,
      failure: preflightBlocked(`PREFLIGHT BLOCKED: package existence query failed unexpectedly (${error instanceof Error ? error.message : String(error)})`)
    };
  }

  try {
    const twoFactorEnabled = trust.twoFactorEnabled(account);
    step('preflight:2fa', `account ${redact(account)} 2FA enabled: ${String(twoFactorEnabled)}`);
    if (twoFactorEnabled !== true) {
      return { ok: false, failure: preflightBlocked(`PREFLIGHT BLOCKED: account ${redact(account)} does not have 2FA enabled`) };
    }
  } catch (error) {
    return {
      ok: false,
      failure: preflightBlocked(`PREFLIGHT BLOCKED: 2FA query failed unexpectedly (${error instanceof Error ? error.message : String(error)})`)
    };
  }

  try {
    const writePermission = trust.writePermission(account);
    step('preflight:write-permission', `account ${redact(account)} write permission: ${writePermission}`);
    if (writePermission !== 'read-write') {
      return { ok: false, failure: preflightBlocked(`PREFLIGHT BLOCKED: account ${redact(account)} lacks read-write permission (observed: ${writePermission})`) };
    }
  } catch (error) {
    return {
      ok: false,
      failure: preflightBlocked(`PREFLIGHT BLOCKED: write permission query failed unexpectedly (${error instanceof Error ? error.message : String(error)})`)
    };
  }

  let identity: RepositoryWorkflowIdentity;
  try {
    identity = trust.repositoryWorkflowIdentity();
    step('preflight:identity', `repository/workflow identity: ${redact(identity.repository)} / ${redact(identity.workflow)}`);
  } catch (error) {
    return {
      ok: false,
      failure: preflightBlocked(`PREFLIGHT BLOCKED: repository/workflow identity query failed unexpectedly (${error instanceof Error ? error.message : String(error)})`)
    };
  }

  let cliTrustSupported: boolean;
  let siteTrustSupported: boolean;
  try {
    const cli = trust.cliTrustCapability();
    const site = trust.siteTrustCapability();
    cliTrustSupported = cli.supported === true;
    siteTrustSupported = site.supported === true;
    step('preflight:capability', `CLI trust support: ${String(cliTrustSupported)}; site trust support: ${String(siteTrustSupported)}`);
    if (cliTrustSupported !== siteTrustSupported) {
      return {
        ok: false,
        failure: {
          state: 'CONFLICT_STOP',
          message: `CONFLICT STOP: CLI/site trusted-publisher capability mismatch (CLI supported=${String(cliTrustSupported)}, site supported=${String(siteTrustSupported)}); read-only findings displayed and automatic mutation stopped`
        }
      };
    }
  } catch (error) {
    return {
      ok: false,
      failure: preflightBlocked(`PREFLIGHT BLOCKED: capability report query failed unexpectedly (${error instanceof Error ? error.message : String(error)})`)
    };
  }

  return {
    ok: true,
    snapshot: {
      npmVersion,
      packageExists: true,
      twoFactorEnabled: true,
      writePermission: 'read-write',
      identity,
      cliTrustSupported: true,
      siteTrustSupported: true
    }
  };
}

interface EntryFindings {
  entries: readonly TrustEntry[];
  findings: readonly string[];
  conflict: boolean;
}

function describeEntries(entries: readonly TrustEntry[], packageName: string): EntryFindings {
  const findings = entries.length > 1
    ? [
        `CONFLICT: multiple Trust entries exist for package ${redact(packageName)} (${entries.length} entries); automatic mutation is stopped`,
        ...entries.map((entry, index) => `entry[${index}]: ${redact(JSON.stringify(entry))}`)
      ]
    : [];
  return { entries, findings, conflict: entries.length > 1 };
}

/**
 * Read-only Trust entry discovery. The listing NEVER mutates; its result is
 * shape-checked so an unparseable native response is refused outright.
 */
function discoverTrustEntries(
  trust: TrustBoundary,
  packageName: string,
  audit: TrustWorkflowStep[]
): { ok: true; discovered: EntryFindings } | { ok: false; failure: GateFailure } {
  let entries: readonly TrustEntry[];
  try {
    entries = trust.listTrustEntries({ packageName });
    audit.push({
      step: 'discovery:trust-entries',
      detail: redact(`read-only trust discovery found ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} for ${packageName}`)
    });
    if (!Array.isArray(entries) || entries.some((entry) => typeof entry?.packageName !== 'string')) {
      return {
        ok: false,
        failure: preflightBlocked('TRUST DISCOVERY BLOCKED: trust listing result shape is invalid; refusing to interpret unparseable native output')
      };
    }
  } catch (error) {
    return {
      ok: false,
      failure: preflightBlocked(`TRUST DISCOVERY BLOCKED: read-only trust listing failed unexpectedly (${error instanceof Error ? error.message : String(error)})`)
    };
  }
  return { ok: true, discovered: describeEntries(entries, packageName) };
}

export function runTrustApplyWorkflow(request: TrustApplyWorkflowRequest): TrustWorkflowResult {
  const audit: TrustWorkflowStep[] = [];
  const stop = (state: TrustWorkflowResultState, message: string): TrustWorkflowResult => (
    buildResult(state, message, audit)
  );

  // 1. Usage validation BEFORE any boundary call.
  const fields = validateStringFields({
    packageName: request.packageName,
    repository: request.repository,
    workflow: request.workflow,
    account: request.account
  });
  if (fields) return stop(fields.state, fields.message);
  audit.push({ step: 'usage-validation', detail: 'required string fields present and sentinel-free' });

  // 2. Stage-only permission must be EXPLICIT; publish permission is never implied.
  if (request.trustPermission !== 'stage-only') {
    return stop(
      'USAGE_REJECTED',
      'TRUST WORKFLOW REJECTED: field=trustPermission must be the explicit value stage-only; publish permission (and --allow-publish) is never implied or generated'
    );
  }
  audit.push({ step: 'permission-model', detail: 'explicit stage-only permission confirmed' });

  if (request.confirmations?.stageOnlyTrust !== true) {
    return stop(
      'USAGE_REJECTED',
      'TRUST WORKFLOW REJECTED: field=confirmations.stageOnlyTrust must be true; apply requires the explicit stage-only Trust confirmation'
    );
  }

  // 3. Read-only capability preflight.
  const preflight = runCapabilityPreflight(request.boundaries.trust, request.packageName, request.account, audit);
  if (!preflight.ok) return stop(preflight.failure.state, preflight.failure.message);
  const snapshot = preflight.snapshot;
  if (
    snapshot.identity.repository !== request.repository
    || snapshot.identity.workflow !== request.workflow
  ) {
    return stop(
      'BLOCKED_BY_POLICY',
      `PREFLIGHT BLOCKED: repository/workflow identity mismatch; checkout identity is ${redact(snapshot.identity.repository)} / ${redact(snapshot.identity.workflow)} and does not match the request`
    );
  }

  // 4. Trust entry discovery + conflict stop.
  const discovery = discoverTrustEntries(request.boundaries.trust, request.packageName, audit);
  if (!discovery.ok) return stop(discovery.failure.state, discovery.failure.message);
  const discovered = discovery.discovered;
  if (discovered.conflict) {
    return buildResult(
      'CONFLICT_STOP',
      `CONFLICT STOP: multiple Trust entries for package ${redact(request.packageName)}; read-only findings displayed and automatic mutation stopped`,
      audit,
      { entries: discovered.entries, findings: discovered.findings, mutationBlocked: true }
    );
  }
  if (discovered.entries.length === 1) {
    return buildResult(
      'BLOCKED_BY_POLICY',
      `TRUST MUTATION BLOCKED: an existing Trust entry is present for package ${redact(request.packageName)}; the tool MUST NOT overwrite existing Trust (FR-19)`,
      audit,
      { entries: discovered.entries, mutationBlocked: true }
    );
  }

  // 5. Deadline evidence gate: default = NO deadline anywhere; a displayed
  //    deadline requires verified versioned official policy evidence. The
  //    gate runs BEFORE the mutation so an unverified attempt can never
  //    display, store, or persist a deadline.
  let deadline: TrustDeadlineDisplay | undefined;
  if (request.requestDeadlineDisplay === true || request.deadlineEvidence !== undefined) {
    const gate = evaluateTrustDeadlineEvidence(request.deadlineEvidence, snapshot.npmVersion);
    if (!gate.ok) {
      return stop('BLOCKED_BY_POLICY', gate.error);
    }
    audit.push({
      step: 'evidence:official-deadline-policy',
      detail: redact(`verified official source: ${gate.evidence.evidenceSource}`)
    });
    deadline = {
      text: gate.evidence.verifiedDeadlineText,
      evidenceSource: gate.evidence.evidenceSource,
      npmVersion: gate.evidence.npmVersion
    };
  }

  // 6. Guarded mutation: record what was verified BEFORE the write.
  const verified: TrustPreflightRecord = {
    npmVersion: snapshot.npmVersion,
    packageExists: snapshot.packageExists,
    twoFactorEnabled: snapshot.twoFactorEnabled,
    writePermission: snapshot.writePermission,
    repository: request.repository,
    workflow: request.workflow,
    existingEntryCount: discovered.entries.length,
    cliTrustSupported: snapshot.cliTrustSupported,
    siteTrustSupported: snapshot.siteTrustSupported
  };
  const generatedArguments: readonly string[] = [
    'trust',
    'apply',
    request.packageName,
    request.repository,
    request.workflow
  ];
  audit.push({
    step: 'mutation:argument-vector',
    detail: redact(`generated positional-only arguments: ${generatedArguments.join(' ')}`)
  });

  try {
    const result = request.boundaries.trust.applyTrust({
      packageName: request.packageName,
      repository: request.repository,
      workflow: request.workflow,
      generatedArguments,
      verified
    });
    audit.push({ step: 'mutation:outcome', detail: redact(`trust apply confirmed for ${result.packageName}`) });
    return buildResult(
      'SUCCEEDED',
      `TRUST APPLY SUCCEEDED for package ${redact(request.packageName)} (stage-only; no --allow-publish generated)`,
      audit,
      {
        generatedArguments,
        verified,
        ...(deadline === undefined ? {} : { deadline })
      }
    );
  } catch (error) {
    if (error instanceof TrustActionUnavailableError) {
      return buildResult(
        'UNKNOWN_OUTCOME',
        'UNKNOWN OUTCOME: trust apply outcome is unavailable after a possible write; reconcile before any retry; no automatic retry',
        audit,
        { generatedArguments, verified }
      );
    }
    if (error instanceof TrustActionFailedError) {
      return buildResult(
        'FAILED',
        `TRUST APPLY FAILED: ${error instanceof Error ? error.message : String(error)} (confirmed failure, no write)`,
        audit,
        { generatedArguments, verified }
      );
    }
    return buildResult(
      'UNKNOWN_OUTCOME',
      `UNKNOWN OUTCOME: trust apply failed unexpectedly (${error instanceof Error ? error.message : String(error)}); the outcome is unresolved; reconcile before any retry; no automatic retry`,
      audit,
      { generatedArguments, verified }
    );
  }
}

export function runTrustListWorkflow(request: TrustListWorkflowRequest): TrustWorkflowResult {
  const audit: TrustWorkflowStep[] = [];
  const stop = (state: TrustWorkflowResultState, message: string): TrustWorkflowResult => (
    buildResult(state, message, audit)
  );

  const fields = validateStringFields({ account: request.account });
  if (fields) return stop(fields.state, fields.message);
  if (request.packageName !== undefined) {
    const packageName = validateStringFields({ packageName: request.packageName });
    if (packageName) return stop(packageName.state, packageName.message);
  }
  audit.push({ step: 'usage-validation', detail: 'list request fields present and sentinel-free' });

  let writePermission: WritePermission;
  try {
    writePermission = request.boundaries.trust.writePermission(request.account);
    audit.push({ step: 'preflight:read-permission', detail: `account ${redact(request.account)} permission: ${writePermission}` });
    if (writePermission === 'none') {
      return stop('BLOCKED_BY_POLICY', `TRUST LIST BLOCKED: account ${redact(request.account)} has no read permission for trust discovery`);
    }
  } catch (error) {
    return stop('FAILED', `TRUST LIST FAILED: read permission query failed unexpectedly (${error instanceof Error ? error.message : String(error)})`);
  }

  const discovery = discoverTrustEntries(request.boundaries.trust, request.packageName ?? '', audit);
  if (!discovery.ok) {
    // Read-only listing failure: operational failure, nothing was mutated.
    return stop('FAILED', `TRUST LIST FAILED: ${discovery.failure.message}`);
  }
  const discovered = discovery.discovered;
  audit.push({
    step: 'discovery:read-only',
    detail: `read-only listing completed; no mutation was attempted${discovered.conflict ? '; conflicts found' : ''}`
  });
  return buildResult(
    'LISTED',
    discovered.conflict
      ? `TRUST LIST COMPLETE: multiple Trust entries found; automatic mutation is blocked until the conflict is resolved by a user`
      : 'TRUST LIST COMPLETE: read-only discovery finished; no mutation attempted',
    audit,
    {
      entries: discovered.entries,
      mutationBlocked: discovered.conflict,
      ...(discovered.conflict ? { findings: discovered.findings } : {})
    }
  );
}

export function runTrustVerifyWorkflow(request: TrustVerifyWorkflowRequest): TrustWorkflowResult {
  const audit: TrustWorkflowStep[] = [];
  const stop = (state: TrustWorkflowResultState, message: string): TrustWorkflowResult => (
    buildResult(state, message, audit)
  );

  const fields = validateStringFields({ packageName: request.packageName, account: request.account });
  if (fields) return stop(fields.state, fields.message);
  audit.push({ step: 'usage-validation', detail: 'verify request fields present and sentinel-free' });

  let writePermission: WritePermission;
  try {
    writePermission = request.boundaries.trust.writePermission(request.account);
    audit.push({ step: 'preflight:read-permission', detail: `account ${redact(request.account)} permission: ${writePermission}` });
    if (writePermission === 'none') {
      return stop('BLOCKED_BY_POLICY', `TRUST VERIFY BLOCKED: account ${redact(request.account)} has no read permission for trust verification`);
    }
  } catch (error) {
    return stop('FAILED', `TRUST VERIFY FAILED: read permission query failed unexpectedly (${error instanceof Error ? error.message : String(error)})`);
  }

  let verifyResult: { packageName: string; shapeValid: boolean; entries: readonly TrustEntry[] };
  try {
    verifyResult = request.boundaries.trust.verifyTrust({ packageName: request.packageName });
    audit.push({ step: 'verify:read-only', detail: 'read-only trust verification completed; no mutation attempted' });
  } catch (error) {
    return stop('FAILED', `TRUST VERIFY FAILED: read-only verification failed unexpectedly (${error instanceof Error ? error.message : String(error)})`);
  }

  if (verifyResult.shapeValid !== true || !Array.isArray(verifyResult.entries)) {
    return stop(
      'BLOCKED_BY_POLICY',
      'TRUST VERIFY BLOCKED: verify result shape is invalid; refusing to interpret unparseable native output'
    );
  }

  const discovered = describeEntries(verifyResult.entries, request.packageName);
  return buildResult(
    'VERIFIED',
    discovered.conflict
      ? 'TRUST VERIFY COMPLETE: result shape verified; multiple/conflicting Trust entries found; automatic mutation is blocked until a user resolves the conflict'
      : 'TRUST VERIFY COMPLETE: result shape verified; no mutation attempted',
    audit,
    {
      entries: discovered.entries,
      mutationBlocked: discovered.conflict,
      ...(discovered.conflict ? { findings: discovered.findings } : {})
    }
  );
}

export function runTrustRevokeWorkflow(request: TrustRevokeWorkflowRequest): TrustWorkflowResult {
  const audit: TrustWorkflowStep[] = [];
  const stop = (state: TrustWorkflowResultState, message: string): TrustWorkflowResult => (
    buildResult(state, message, audit)
  );

  // 1. Usage validation BEFORE any boundary call.
  const fields = validateStringFields({ packageName: request.packageName, account: request.account });
  if (fields) return stop(fields.state, fields.message);
  audit.push({ step: 'usage-validation', detail: 'required string fields present and sentinel-free' });

  // 2. Revoke has its OWN destructive confirmation (necessary, never sufficient:
  //    even confirmed, automated revoke can never mutate — see below).
  if (request.confirmations?.revokeDestructive !== true) {
    return stop(
      'USAGE_REJECTED',
      'TRUST WORKFLOW REJECTED: field=confirmations.revokeDestructive must be true; revoke requires its own explicit destructive confirmation'
    );
  }
  audit.push({ step: 'confirmation:destructive-revoke', detail: 'own destructive confirmation present' });

  // 3. Read-only capability preflight (same queries as apply).
  const preflight = runCapabilityPreflight(request.boundaries.trust, request.packageName, request.account, audit);
  if (!preflight.ok) return stop(preflight.failure.state, preflight.failure.message);

  // 4. FR-19: the tool MUST NOT revoke existing Trust. With entries present,
  //    mutation is blocked; with zero entries there is nothing to revoke.
  //    Automated revoke therefore can NEVER mutate — real revoke is a MANUAL
  //    gate wired outside this core.
  const discovery = discoverTrustEntries(request.boundaries.trust, request.packageName, audit);
  if (!discovery.ok) return stop(discovery.failure.state, discovery.failure.message);
  const discovered = discovery.discovered;
  if (discovered.conflict) {
    return buildResult(
      'CONFLICT_STOP',
      `CONFLICT STOP: multiple Trust entries for package ${redact(request.packageName)}; read-only findings displayed and automatic mutation stopped`,
      audit,
      { entries: discovered.entries, findings: discovered.findings, mutationBlocked: true }
    );
  }
  if (discovered.entries.length >= 1) {
    return buildResult(
      'BLOCKED_BY_POLICY',
      `TRUST REVOKE BLOCKED: the tool MUST NOT revoke existing Trust (FR-19); existing Trust entries for package ${redact(request.packageName)} are displayed read-only and real revoke is a MANUAL gate`,
      audit,
      { entries: discovered.entries, mutationBlocked: true }
    );
  }
  return stop(
    'BLOCKED_BY_POLICY',
    `TRUST REVOKE BLOCKED: no Trust entries found for package ${redact(request.packageName)}; nothing to revoke and no mutation performed`
  );
}
