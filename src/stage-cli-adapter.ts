// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Real npm stage CLI adapter implementing the injected StageBoundary and
 * RegistryBoundary through an injected NpmProcessRunner. Every process and
 * network effect is delegated to that runner; this module performs no I/O of
 * its own. It is NOT selected by the public CLI by default -- it is a
 * programmatic seam for authorized disposable-package integration.
 *
 * Fail-closed rules:
 * - secret-bearing argv/env is rejected before any process call;
 * - write operations (publish / publishDirect / approve / reject) require an
 *   explicit allowWrites opt-in AND a package in disposablePackages;
 * - unparseable or schema-invalid output becomes an "unavailable" error,
 *   never a success;
 * - a non-zero exit code after a possible write is StageActionUnavailableError
 *   (outcome unresolved), never a plain failure;
 * - the evidence label only describes the runner, never a Registry
 *   authentication or a passkey ceremony.
 */
import {
  containsSecret,
  redact
} from './redact.js';
import type {
  NpmExecBrokerAutomation,
  NpmProcessResult,
  NpmProcessRunner
} from './npm-exec.js';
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
  type StageRecord
} from './stage-boundaries.js';

export interface StageCliAdapterOptions {
  /** The only side-effect surface; a recording stub or a real PTY runner. */
  readonly runner: NpmProcessRunner;
  /** Evidence label for the runner; never implies Registry authentication. */
  readonly executionMode: 'recorded' | 'real-local';
  /** Child environment. Secret names/values and non-allowlisted names are blocked. */
  readonly env?: Readonly<Record<string, string>>;
  /** Explicit opt-in for any write operation. Default false. */
  readonly allowWrites?: boolean;
  /** Additional explicit opt-in for destructive reject. Default false. */
  readonly disposableReject?: boolean;
  /** Package names authorized for real writes (disposable test packages). */
  readonly disposablePackages?: readonly string[];
}

export interface StageCliAdapter extends StageBoundary, RegistryBoundary {
  readonly executionMode: 'recorded' | 'real-local';
  readonly calls: readonly (readonly string[])[];
}

const AUTOMATION_OFF: NpmExecBrokerAutomation = Object.freeze({
  challengeInspection: false,
  providerSelection: false,
  authAutomation: false
});

const SECRET_ENV_PATTERN =
  /(?:PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|OTP|CREDENTIAL|AUTH|API[-_]?KEY|BEARER|COOKIE|ASSERTION|PRIVATE[-_]?KEY|NPM_CONFIG)/i;

const PACKAGE_NAME_PATTERN = /^(?:@[A-Za-z0-9._-]+\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/;
const STAGE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{3,127}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_INTEGRITY_PREFIX = 'sha256-';

function assertPackageName(packageName: string): void {
  if (typeof packageName !== 'string' || !PACKAGE_NAME_PATTERN.test(packageName) || containsSecret(packageName)) {
    throw new IllegalStageUseError('STAGE ADAPTER REJECTED: invalid or secret-bearing package name');
  }
}

function assertStageId(stageId: string): void {
  if (typeof stageId !== 'string' || !STAGE_ID_PATTERN.test(stageId.trim()) || containsSecret(stageId)) {
    throw new IllegalStageUseError('STAGE ADAPTER REJECTED: invalid or secret-bearing stage id');
  }
}

function assertArtifactPath(artifactPath: string): void {
  if (
    typeof artifactPath !== 'string' ||
    !artifactPath.endsWith('.tgz') ||
    artifactPath.includes('\n') ||
    containsSecret(artifactPath)
  ) {
    throw new IllegalStageUseError('STAGE ADAPTER REJECTED: artifact must be a frozen .tgz path');
  }
}

/**
 * Parse npm --json output. npm may wrap JSON with leading/trailing noise, so
 * the first array/object opener and the last closer are used as boundaries.
 */
function parseJson(text: string | undefined): unknown {
  if (typeof text !== 'string') {
    throw new RegistryReadUnavailableError('STAGE ADAPTER: child produced no stdout for JSON parsing');
  }
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    throw new RegistryReadUnavailableError('STAGE ADAPTER: child stdout was empty');
  }
  // Scalars such as "1.2.3" are valid npm --json output for `view <pkg> version`.
  try {
    return JSON.parse(trimmed);
  } catch {
    // fall through to bounded object/array extraction
  }
  const firstOpen = trimmed.search(/[[{]/);
  const lastClose = Math.max(trimmed.lastIndexOf(']'), trimmed.lastIndexOf('}'));
  if (firstOpen < 0 || lastClose < firstOpen) {
    throw new RegistryReadUnavailableError('STAGE ADAPTER: no JSON value found in child output');
  }
  try {
    return JSON.parse(trimmed.slice(firstOpen, lastClose + 1));
  } catch {
    throw new RegistryReadUnavailableError('STAGE ADAPTER: child output was not valid JSON');
  }
}

function parseStringOrSingleton(value: unknown): string {
  if (typeof value === 'string' && value.length > 0 && !containsSecret(value)) return value;
  if (Array.isArray(value) && value.length === 1 && typeof value[0] === 'string' && value[0].length > 0) {
    return value[0];
  }
  throw new RegistryReadUnavailableError('STAGE ADAPTER: expected a single string value from child output');
}

function parseStringRecord(value: unknown): Readonly<Record<string, string>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new RegistryReadUnavailableError('STAGE ADAPTER: expected a JSON object from child output');
  }
  const record: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'string' || containsSecret(item)) {
      throw new RegistryReadUnavailableError('STAGE ADAPTER: JSON object contained a non-string or secret value');
    }
    record[key] = item;
  }
  return record;
}

function parseStageRecords(value: unknown): readonly StageRecord[] {
  if (!Array.isArray(value)) {
    throw new RegistryReadUnavailableError('STAGE ADAPTER: expected a JSON array of stage records');
  }
  return value.map((item) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new RegistryReadUnavailableError('STAGE ADAPTER: invalid stage record shape');
    }
    const raw = item as Record<string, unknown>;
    const stageId = raw['stageId'] ?? raw['id'];
    const packageName = raw['packageName'] ?? raw['name'];
    const packageVersion = raw['packageVersion'] ?? raw['version'];
    if (
      typeof stageId !== 'string' ||
      typeof packageName !== 'string' ||
      typeof packageVersion !== 'string'
    ) {
      throw new RegistryReadUnavailableError('STAGE ADAPTER: stage record missing required fields');
    }
    const status = raw['status'];
    return {
      stageId,
      packageName,
      packageVersion,
      ...(typeof status === 'string' ? { status } : {})
    };
  });
}

/**
 * Parse `npm stage download <id> --json`. npm emits a single-key object keyed
 * by package name whose value carries name/version/filename/size/integrity/
 * shasum/entryCount. Any other shape is unavailable (never a partial success).
 */
function parseDownloadDescriptor(value: unknown, stageId: string): StageDownloadDescriptor {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new RegistryReadUnavailableError('STAGE ADAPTER: stage download did not return a JSON object');
  }
  const entries = Object.values(value as Record<string, unknown>);
  if (entries.length !== 1) {
    throw new RegistryReadUnavailableError('STAGE ADAPTER: stage download envelope must contain exactly one package entry');
  }
  const inner = entries[0];
  if (typeof inner !== 'object' || inner === null || Array.isArray(inner)) {
    throw new RegistryReadUnavailableError('STAGE ADAPTER: stage download entry is not an object');
  }
  const raw = inner as Record<string, unknown>;
  const packageName = raw['name'];
  const packageVersion = raw['version'];
  const filename = raw['filename'];
  if (
    typeof packageName !== 'string' || packageName.length === 0
    || typeof packageVersion !== 'string' || packageVersion.length === 0
    || typeof filename !== 'string' || filename.length === 0
  ) {
    throw new RegistryReadUnavailableError('STAGE ADAPTER: stage download entry missing name/version/filename');
  }
  const optionalString = (key: string): string | undefined => {
    const candidate = raw[key];
    return typeof candidate === 'string' && candidate.length > 0 ? candidate : undefined;
  };
  const optionalNumber = (key: string): number | undefined => {
    const candidate = raw[key];
    return typeof candidate === 'number' && Number.isFinite(candidate) ? candidate : undefined;
  };
  return {
    stageId,
    packageName,
    packageVersion,
    filename,
    ...(optionalNumber('size') === undefined ? {} : { size: optionalNumber('size') }),
    ...(optionalString('integrity') === undefined ? {} : { integrity: optionalString('integrity') }),
    ...(optionalString('shasum') === undefined ? {} : { shasum: optionalString('shasum') }),
    ...(optionalNumber('entryCount') === undefined ? {} : { entryCount: optionalNumber('entryCount') })
  };
}

/**
 * stage publish / approve / reject have no --json flag. A stage id is only
 * trusted when exactly one unambiguous candidate is present; otherwise the
 * write outcome is unresolved and must be reconciled before any retry.
 */
function parseStageIdAfterWrite(result: NpmProcessResult, operation: string): string {
  if (result.exitCode !== undefined && result.exitCode !== 0) {
    throw new StageActionUnavailableError(
      `STAGE ${operation} OUTCOME UNRESOLVED: child exit ${result.exitCode}: ${redact(result.stderr ?? result.stdout ?? '')}`
    );
  }
  const text = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  const candidates = new Set<string>();
  const tokens = text.split(/[^A-Za-z0-9._:-]+/).filter((token) => STAGE_ID_PATTERN.test(token));
  for (const token of tokens) {
    if (UUID_PATTERN.test(token)) candidates.add(token);
  }
  if (candidates.size === 0) {
    for (const token of tokens) {
      if (/^st[_-]/i.test(token)) candidates.add(token);
    }
  }
  if (candidates.size !== 1) {
    throw new StageActionUnavailableError(
      `STAGE ${operation} OUTCOME UNRESOLVED: stage id could not be determined from child output; reconcile before any retry`
    );
  }
  return [...candidates][0] as string;
}

function requireWriteAllowed(options: StageCliAdapterOptions, packageName: string): void {
  if (options.allowWrites !== true) {
    throw new StageActionFailedError('STAGE ADAPTER BLOCKED: write operations require an explicit allowWrites opt-in');
  }
  const allowlist = options.disposablePackages ?? [];
  if (!allowlist.includes(packageName)) {
    throw new StageActionFailedError(
      'STAGE ADAPTER BLOCKED: package is not an authorized disposable package for real writes'
    );
  }
}

export function createStageCliAdapter(options: StageCliAdapterOptions): StageCliAdapter {
  const calls: (readonly string[])[] = [];
  const env = options.env ?? {};

  const invoke = (args: readonly string[]): NpmProcessResult => {
    const childEnv: Record<string, string> = {};
    for (const [name, value] of Object.entries(env)) {
      if (SECRET_ENV_PATTERN.test(name) || containsSecret(value)) {
        throw new StageActionFailedError('STAGE ADAPTER BLOCKED: secret-bearing child environment [REDACTED]');
      }
      childEnv[name] = value;
    }
    if (args.some((arg) => containsSecret(arg) || arg.includes('\n'))) {
      throw new StageActionFailedError('STAGE ADAPTER BLOCKED: secret-bearing or malformed argv value [REDACTED]');
    }
    calls.push([...args]);
    try {
      return options.runner(args, childEnv, {
        globalConfigAccess: 'none',
        configMutation: 'forbidden',
        manualOnly: false,
        brokerAutomation: AUTOMATION_OFF,
        launcher: options.executionMode === 'real-local'
          ? {
              kind: 'real-pty',
              verified: true,
              note: 'Opt-in real npm stage CLI process via the PTY runner. Not a Registry-authenticated or passkey-authenticated operation.'
            }
          : {
              kind: 'pty-stub',
              verified: false,
              note: 'Recording stub only; no real npm process was launched.'
            },
        providerScope: {
          provider: 'none',
          challengeId: undefined,
          scopeToken: 'stage-cli-adapter-scope',
          disposed: false
        }
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new StageActionUnavailableError(
        `STAGE ADAPTER: child runner failed: ${redact(message)}`
      );
    }
  };

  const readJson = (args: readonly string[]): unknown => {
    const result = invoke(args);
    if (result.exitCode !== undefined && result.exitCode !== 0) {
      throw new RegistryReadUnavailableError(
        `STAGE ADAPTER: child exit ${result.exitCode}: ${redact(result.stderr ?? result.stdout ?? '')}`
      );
    }
    return parseJson(result.stdout);
  };

  return {
    executionMode: options.executionMode,
    calls,

    publish(request: StagePublishRequest): StagePublishResult {
      assertPackageName(request.packageName);
      assertArtifactPath(request.artifactPath);
      requireWriteAllowed(options, request.packageName);
      const result = invoke(['stage', 'publish', request.artifactPath]);
      return { stageId: parseStageIdAfterWrite(result, 'PUBLISH') };
    },

    publishDirect(request: DirectPublishRequest): DirectPublishResult {
      assertPackageName(request.packageName);
      assertArtifactPath(request.artifactPath);
      requireWriteAllowed(options, request.packageName);
      const result = invoke(['publish', request.artifactPath]);
      if (result.exitCode !== undefined && result.exitCode !== 0) {
        throw new StageActionUnavailableError(
          `DIRECT PUBLISH OUTCOME UNRESOLVED: child exit ${result.exitCode}: ${redact(result.stderr ?? result.stdout ?? '')}`
        );
      }
      return { packageName: request.packageName, packageVersion: request.packageVersion };
    },

    list(request: StageListRequest): readonly StageRecord[] {
      const args = ['stage', 'list', '--json'];
      if (request.packageName !== undefined) {
        assertPackageName(request.packageName);
        args.push(request.packageName);
      }
      return parseStageRecords(readJson(args));
    },

    inspect(stageId: string): StageRecord {
      assertStageId(stageId);
      const raw = readJson(['stage', 'view', stageId, '--json']);
      const records = parseStageRecords(Array.isArray(raw) ? raw : [raw]);
      if (records.length !== 1) {
        throw new RegistryReadUnavailableError('STAGE ADAPTER: stage view did not return exactly one record');
      }
      return records[0] as StageRecord;
    },

    download(stageId: string): StageDownloadDescriptor {
      assertStageId(stageId);
      const raw = readJson(['stage', 'download', stageId, '--json']);
      return parseDownloadDescriptor(raw, stageId);
    },

    readArtifactDigest(stageId: string): string {
      assertStageId(stageId);
      const raw = readJson(['stage', 'view', stageId, '--json']);
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new RegistryReadUnavailableError('STAGE ADAPTER: stage view did not return a record object');
      }
      const record = raw as Record<string, unknown>;
      const digest = record['sha256'] ?? record['digest'];
      if (typeof digest !== 'string' || !/^sha256:[0-9a-f]{64}$/i.test(digest)) {
        throw new RegistryReadUnavailableError(
          'STAGE ADAPTER: staged artifact digest unavailable or not sha256:<hex>; no approval is attempted'
        );
      }
      return digest;
    },

    approve(stageId: string, record: StageApprovalRecord): StageActionResult {
      assertStageId(stageId);
      assertPackageName(record.packageName);
      if (!/^sha256:[0-9a-f]{64}$/i.test(record.tarballHash) || containsSecret(record.manifestHash)) {
        throw new IllegalStageUseError('STAGE ADAPTER REJECTED: approval record digest/manifest hash is invalid');
      }
      requireWriteAllowed(options, record.packageName);
      const result = invoke(['stage', 'approve', stageId]);
      if (result.exitCode !== undefined && result.exitCode !== 0) {
        throw new StageActionUnavailableError(
          `STAGE APPROVE OUTCOME UNRESOLVED: child exit ${result.exitCode}: ${redact(result.stderr ?? result.stdout ?? '')}`
        );
      }
      return { stageId };
    },

    reject(stageId: string): StageActionResult {
      assertStageId(stageId);
      if (options.allowWrites !== true) {
        throw new StageActionFailedError('STAGE ADAPTER BLOCKED: reject requires an explicit allowWrites opt-in');
      }
      if (options.disposableReject !== true) {
        throw new StageActionFailedError(
          'STAGE ADAPTER BLOCKED: reject is destructive and requires an explicit disposableReject opt-in'
        );
      }
      // Reject only carries a Stage ID; inspect it first so the authorization
      // gate can still bind the destructive write to an allowlisted package.
      const target = this.inspect(stageId);
      requireWriteAllowed(options, target.packageName);
      const result = invoke(['stage', 'reject', stageId]);
      if (result.exitCode !== undefined && result.exitCode !== 0) {
        throw new StageActionUnavailableError(
          `STAGE REJECT OUTCOME UNRESOLVED: child exit ${result.exitCode}: ${redact(result.stderr ?? result.stdout ?? '')}`
        );
      }
      return { stageId };
    },

    versionMetadata(packageName: string): RegistryVersionMetadata {
      assertPackageName(packageName);
      const version = parseStringOrSingleton(readJson(['view', packageName, 'version', '--json']));
      const distTags = parseStringRecord(readJson(['view', packageName, 'dist-tags', '--json']));
      return { version, distTags };
    },

    tarballSha256(packageName: string, version: string): string {
      assertPackageName(packageName);
      if (typeof version !== 'string' || !PACKAGE_NAME_PATTERN.test(version)) {
        throw new RegistryReadUnavailableError('STAGE ADAPTER: invalid version value');
      }
      const integrity = parseStringOrSingleton(
        readJson(['view', `${packageName}@${version}`, 'dist.integrity', '--json'])
      );
      if (!integrity.startsWith(SHA256_INTEGRITY_PREFIX)) {
        throw new RegistryReadUnavailableError(
          'STAGE ADAPTER: registry integrity is not sha256; a tarball-download digest reader is required before postconditions can be verified'
        );
      }
      const encoded = integrity.slice(SHA256_INTEGRITY_PREFIX.length);
      return `sha256:${Buffer.from(encoded, 'base64').toString('hex')}`;
    }
  };
}
