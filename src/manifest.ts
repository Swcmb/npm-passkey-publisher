// SPDX-License-Identifier: GPL-3.0-or-later
import { createHash } from 'node:crypto';
import { validateCapability, type ApprovalCapability } from './capability.js';
import { EXIT_CODES } from './exit-codes.js';
import {
  NPM_COMMAND_CATALOG,
  type NpmCommandCatalogEntry,
  type NpmCommandRiskClass
} from './npm-exec.js';
import { containsSecret, redact } from './redact.js';

export const MANIFEST_SCHEMA_VERSION = 1;

export interface ManifestRegistry {
  url: string;
  account: string;
}

export interface ManifestPackageIdentity {
  name: string;
  version: string;
}

export interface ManifestPackage {
  path: string;
  identity: ManifestPackageIdentity;
}

export interface ManifestOperation {
  id: string;
  catalogId: string;
  package?: string;
  dependsOn?: readonly string[];
  status?: 'supported' | 'planned';
}

export interface ManifestModes {
  interactive?: boolean;
  publishMode?: string;
}

export interface ManifestReview {
  requestedBy: string;
  reviewedBy: string;
  summary: string;
  confirmedAt: string;
  note?: string;
}

export interface Manifest {
  manifestVersion: number;
  batchId: string;
  registry: ManifestRegistry;
  packages: readonly ManifestPackage[];
  operations: readonly ManifestOperation[];
  modes: ManifestModes;
  review: ManifestReview;
}

export interface ManifestOperationPlan {
  id: string;
  catalogId: string;
  package?: string;
  dependsOn: readonly string[];
  resolvedOrder: number;
  supportStatus: 'supported' | 'unsupported';
  riskClass: NpmCommandRiskClass;
  requiresSeparateConfirmation: boolean;
  executable: boolean;
  plannedOnly: boolean;
  authorizable: boolean;
}

export interface ManifestPlan {
  ok: true;
  readOnly: true;
  manifest: Manifest;
  manifestHash: string;
  operations: readonly ManifestOperationPlan[];
  report: string;
}

export type ManifestFailure = {
  ok: false;
  exitCode: number;
  error: string;
};

export type ManifestValidationResult =
  | { ok: true; manifest: Manifest }
  | ManifestFailure;

export type ManifestPlanResult = ManifestPlan | ManifestFailure;

export type WriteGateResult = { ok: true } | ManifestFailure;

export interface ManifestDependencies {
  catalog?: readonly NpmCommandCatalogEntry[];
  now?: Date;
  spawn?: (...args: unknown[]) => never;
  registry?: { publish?: (...args: unknown[]) => never; write?: (...args: unknown[]) => never };
}

export interface PlanManifestRequest extends ManifestDependencies {
  manifest: Manifest;
}

export type ValidateManifestTextOptions = ManifestDependencies;

export interface AuthorizeWriteRequest extends ManifestDependencies {
  manifestHash: string;
  operation: string;
  candidateArtifactDigest: string;
  capability: unknown;
  plan?: ManifestPlan;
  destructiveActionConfirmed?: boolean;
  destructiveCatalogIds?: readonly string[];
}

const TOP_LEVEL_KEYS = new Set([
  'manifestVersion',
  'batchId',
  'registry',
  'packages',
  'operations',
  'modes',
  'review'
]);

const REGISTRY_KEYS = new Set(['url', 'account']);
const PACKAGE_KEYS = new Set(['path', 'identity']);
const IDENTITY_KEYS = new Set(['name', 'version']);
const OPERATION_KEYS = new Set(['id', 'catalogId', 'package', 'dependsOn', 'status']);
const MODE_KEYS = new Set(['interactive', 'publishMode']);
const REVIEW_KEYS = new Set(['requestedBy', 'reviewedBy', 'summary', 'confirmedAt', 'note']);

const SECRET_KEY_PATTERN = /(?:password|passwd|passphrase|secret|token|otp|credential|apikey|accesstoken|refreshtoken|bearer|cookie|assertion|privatekey)/i;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type CatalogIndexResult =
  | { ok: true; byId: Map<string, NpmCommandCatalogEntry> }
  | { ok: false; exitCode: number; error: string };

function catalogIndex(catalog: readonly NpmCommandCatalogEntry[]): CatalogIndexResult {
  const byId = new Map<string, NpmCommandCatalogEntry>();
  for (const entry of catalog) {
    if (byId.has(entry.id)) {
      return {
        ok: false,
        exitCode: EXIT_CODES.usageError,
        error: redact(`MANIFEST INVALID: field=catalog duplicate catalog id=${entry.id}`)
      };
    }
    byId.set(entry.id, entry);
  }
  return { ok: true, byId };
}

function isDestructive(entry: NpmCommandCatalogEntry | undefined): boolean {
  return entry?.riskClass === 'destructive';
}

class DependencyCycleError extends Error {
  public readonly cycle: readonly string[];

  public constructor(cycle: readonly string[]) {
    super(`operation dependency cycle: ${cycle.join(' -> ')}`);
    this.cycle = cycle;
  }
}

function validationFailure(field: string, reason: string, value?: string): ManifestFailure {
  const detail = value === undefined ? '' : `; value=${redact(value)}`;
  return {
    ok: false,
    exitCode: EXIT_CODES.usageError,
    error: redact(`MANIFEST INVALID: field=${field} ${reason}${detail}`)
  };
}

function policyFailure(field: string, reason: string, value?: string): ManifestFailure {
  const detail = value === undefined ? '' : `; value=${redact(value)}`;
  return {
    ok: false,
    exitCode: EXIT_CODES.policyBlock,
    error: redact(`MANIFEST REJECTED: field=${field} ${reason}${detail} [REDACTED]`)
  };
}

function findSecretTree(value: unknown, field: string): string | undefined {
  if (typeof value === 'string') {
    return containsSecret(value) ? field : undefined;
  }
  if (Array.isArray(value)) {
    for (const [index, child] of value.entries()) {
      const found = findSecretTree(child, field ? `${field}[${index}]` : `[${index}]`);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!isObject(value)) return undefined;
  for (const [key, child] of Object.entries(value)) {
    const childField = field ? `${field}.${key}` : key;
    if (SECRET_KEY_PATTERN.test(key) || findSecretTree(key, childField) !== undefined) {
      return childField;
    }
    const found = findSecretTree(child, childField);
    if (found !== undefined) return found;
  }
  return undefined;
}

function rejectUnexpectedKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>, field: string): ManifestValidationResult | undefined {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      return validationFailure(field ? `${field}.${key}` : key, 'is not allowed');
    }
  }
  return undefined;
}

function isSafePath(value: string): boolean {
  if (value.length === 0 || value.includes('\0')) return false;
  if (value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\')) return false;
  const normalized = value.replace(/\\/g, '/');
  if (normalized.split('/').some((segment) => segment === '..')) return false;
  const withoutDot = normalized.startsWith('./') ? normalized.slice(2) : normalized;
  return withoutDot.length > 0 && !withoutDot.split('/').some((segment) => segment === '' || segment === '.');
}

function isPackageName(value: string): boolean {
  return /^(?:@[A-Za-z0-9._-]+\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);
}

function isTimestamp(value: string): boolean {
  return !Number.isNaN(Date.parse(value));
}

function validateManifestObject(
  value: unknown,
  catalog: readonly NpmCommandCatalogEntry[],
  catalogById: Map<string, NpmCommandCatalogEntry>
): ManifestValidationResult {
  const secretField = findSecretTree(value, '');
  if (secretField !== undefined) {
    return policyFailure(secretField, 'contains a secret sentinel', secretField);
  }
  if (!isObject(value)) {
    return validationFailure('manifest', 'must be a JSON object');
  }

  const unexpected = rejectUnexpectedKeys(value, TOP_LEVEL_KEYS, '');
  if (unexpected) return unexpected;

  if (value.manifestVersion !== MANIFEST_SCHEMA_VERSION) {
    return validationFailure('manifestVersion', `must equal ${MANIFEST_SCHEMA_VERSION}`);
  }
  if (typeof value.batchId !== 'string' || value.batchId.trim().length === 0) {
    return validationFailure('batchId', 'must be a non-empty string');
  }

  if (!isObject(value.registry)) {
    return validationFailure('registry', 'must be an object');
  }
  const registryUnexpected = rejectUnexpectedKeys(value.registry, REGISTRY_KEYS, 'registry');
  if (registryUnexpected) return registryUnexpected;
  if (typeof value.registry.url !== 'string' || !/^https:\/\/[^\s/]+(?::\d+)?(?:\/.*)?$/.test(value.registry.url)) {
    return validationFailure('registry.url', 'must be an https URL');
  }
  if (typeof value.registry.account !== 'string' || value.registry.account.trim().length === 0) {
    return validationFailure('registry.account', 'must be a non-empty string');
  }

  if (!Array.isArray(value.packages) || value.packages.length === 0) {
    return validationFailure('packages', 'must be a non-empty array');
  }
  for (const [index, entry] of value.packages.entries()) {
    const field = `packages[${index}]`;
    if (!isObject(entry)) return validationFailure(field, 'must be an object');
    const packageUnexpected = rejectUnexpectedKeys(entry, PACKAGE_KEYS, field);
    if (packageUnexpected) return packageUnexpected;
    if (typeof entry.path !== 'string' || !isSafePath(entry.path)) {
      return validationFailure(`${field}.path`, 'must be a repository-relative ./ path');
    }
    if (!isObject(entry.identity)) {
      return validationFailure(`${field}.identity`, 'must be an object');
    }
    const identityUnexpected = rejectUnexpectedKeys(entry.identity, IDENTITY_KEYS, `${field}.identity`);
    if (identityUnexpected) return identityUnexpected;
    if (typeof entry.identity.name !== 'string' || !isPackageName(entry.identity.name)) {
      return validationFailure(`${field}.identity.name`, 'must be a valid npm package name');
    }
    if (typeof entry.identity.version !== 'string' || entry.identity.version.trim().length === 0) {
      return validationFailure(`${field}.identity.version`, 'must be a non-empty string');
    }
  }

  if (!Array.isArray(value.operations) || value.operations.length === 0) {
    return validationFailure('operations', 'must be a non-empty array');
  }
  const ids = new Set<string>();
  for (const [index, operation] of value.operations.entries()) {
    const field = `operations[${index}]`;
    if (!isObject(operation)) return validationFailure(field, 'must be an object');
    const operationUnexpected = rejectUnexpectedKeys(operation, OPERATION_KEYS, field);
    if (operationUnexpected) return operationUnexpected;
    if (typeof operation.id !== 'string' || operation.id.trim().length === 0) {
      return validationFailure(`${field}.id`, 'must be a non-empty string');
    }
    if (ids.has(operation.id)) {
      return validationFailure(`${field}.id`, 'must be unique');
    }
    ids.add(operation.id);
    if (typeof operation.catalogId !== 'string' || !catalogById.has(operation.catalogId)) {
      return validationFailure(`${field}.catalogId`, 'must resolve to a catalog entry');
    }
    if (operation.package !== undefined && (typeof operation.package !== 'string' || !isPackageName(operation.package))) {
      return validationFailure(`${field}.package`, 'must be a valid npm package name');
    }
    if (operation.dependsOn !== undefined) {
      if (!Array.isArray(operation.dependsOn) || operation.dependsOn.some((id) => typeof id !== 'string')) {
        return validationFailure(`${field}.dependsOn`, 'must be an array of operation ids');
      }
    }
    const catalogEntry = catalogById.get(operation.catalogId as string);
    // A batch human-gated shape is deliberately still `unsupported` globally,
    // so it must be allowed to be planned rather than forced to "planned".
    const batchHumanGatedEntry = catalogEntry?.batchWriteMode === 'human-gated';
    if (catalogEntry?.status === 'unsupported' && !batchHumanGatedEntry && operation.status !== 'planned') {
      return validationFailure(`${field}.status`, 'must be "planned" for an unsupported catalog operation');
    }
    if (catalogEntry?.status === 'unsupported' && batchHumanGatedEntry && operation.status === 'planned') {
      return validationFailure(`${field}.status`, 'a batch human-gated operation must not be marked "planned"');
    }
    if (catalogEntry?.status === 'supported' && operation.status !== undefined && operation.status !== 'supported') {
      return validationFailure(`${field}.status`, 'must be "supported" for a supported catalog operation');
    }
  }
  for (const [index, operation] of value.operations.entries()) {
    if (!Array.isArray(operation.dependsOn)) continue;
    for (const dependency of operation.dependsOn) {
      if (!ids.has(dependency as string)) {
        return validationFailure(`operations[${index}].dependsOn`, `references unknown operation ${String(dependency)}`);
      }
    }
  }

  if (!isObject(value.modes)) return validationFailure('modes', 'must be an object');
  const modesUnexpected = rejectUnexpectedKeys(value.modes, MODE_KEYS, 'modes');
  if (modesUnexpected) return modesUnexpected;
  if (value.modes.interactive !== undefined && typeof value.modes.interactive !== 'boolean') {
    return validationFailure('modes.interactive', 'must be a boolean');
  }
  if (value.modes.publishMode !== undefined && !['stage', 'direct'].includes(value.modes.publishMode as string)) {
    return validationFailure('modes.publishMode', 'must be one of stage, direct');
  }

  if (!isObject(value.review)) return validationFailure('review', 'must be an object');
  const reviewUnexpected = rejectUnexpectedKeys(value.review, REVIEW_KEYS, 'review');
  if (reviewUnexpected) return reviewUnexpected;
  for (const field of ['requestedBy', 'reviewedBy', 'summary'] as const) {
    if (typeof value.review[field] !== 'string' || value.review[field].trim().length === 0) {
      return validationFailure(`review.${field}`, 'must be a non-empty string');
    }
  }
  if (typeof value.review.confirmedAt !== 'string' || !isTimestamp(value.review.confirmedAt)) {
    return validationFailure('review.confirmedAt', 'must be a valid timestamp');
  }
  if (value.review.note !== undefined && typeof value.review.note !== 'string') {
    return validationFailure('review.note', 'must be a string');
  }

  return { ok: true, manifest: value as unknown as Manifest };
}

export function validateManifestText(
  text: string,
  options: ValidateManifestTextOptions = {}
): ManifestValidationResult {
  if (containsSecret(text)) {
    return policyFailure('manifest', 'contains a secret sentinel', text);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return validationFailure('manifest', 'is not valid JSON');
  }
  const catalog = options.catalog ?? NPM_COMMAND_CATALOG;
  const indexed = catalogIndex(catalog);
  if (!indexed.ok) return indexed;
  return validateManifestObject(parsed, catalog, indexed.byId);
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!isObject(value)) return value;
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    result[key] = canonicalize(value[key]);
  }
  return result;
}

export function canonicalManifestHash(manifest: Manifest): string {
  const canonical = JSON.stringify(canonicalize(manifest));
  return `sha256:${createHash('sha256').update(canonical, 'utf8').digest('hex')}`;
}

function resolveOrder(operations: readonly ManifestOperation[]): Map<string, number> {
  const byId = new Map(operations.map((operation) => [operation.id, operation]));
  const order = new Map<string, number>();
  const stack: string[] = [];
  const visiting = new Set<string>();

  const visit = (id: string): number => {
    const existing = order.get(id);
    if (existing !== undefined) return existing;
    if (visiting.has(id)) {
      const start = stack.indexOf(id);
      throw new DependencyCycleError([...stack.slice(start), id]);
    }
    visiting.add(id);
    stack.push(id);
    const operation = byId.get(id);
    let position = 0;
    for (const dependency of operation?.dependsOn ?? []) {
      position = Math.max(position, visit(dependency) + 1);
    }
    stack.pop();
    visiting.delete(id);
    const resolved = position;
    order.set(id, resolved);
    return resolved;
  };

  for (const operation of operations) visit(operation.id);
  return order;
}

export function planManifest(request: PlanManifestRequest): ManifestPlanResult {
  const catalog = request.catalog ?? NPM_COMMAND_CATALOG;
  const indexed = catalogIndex(catalog);
  if (!indexed.ok) return indexed;
  const catalogById = indexed.byId;
  const validation = validateManifestObject(request.manifest, catalog, catalogById);
  if (validation.ok === false) return validation;
  if (validation.ok !== true) {
    return {
      ok: false,
      exitCode: EXIT_CODES.usageError,
      error: 'MANIFEST INVALID: field=manifest validation did not converge'
    };
  }
  const manifest: Manifest = validation.manifest;
  let order: Map<string, number>;
  try {
    order = resolveOrder(manifest.operations);
  } catch (error) {
    if (error instanceof DependencyCycleError) {
      return validationFailure(
        'operations[0].dependsOn',
        `contains a dependency cycle ${error.cycle.join(' -> ')}`
      );
    }
    throw error;
  }
  const manifestHash = canonicalManifestHash(manifest);
  const operations: ManifestOperationPlan[] = manifest.operations.map((operation) => {
    const entry = catalogById.get(operation.catalogId);
    const status = entry?.status ?? 'unsupported';
    const riskClass = entry?.riskClass ?? 'state-changing';
    // A globally unsupported shape may still be planned when it carries the
    // batch-only human-gated capability: the ordinary `exec` route keeps
    // refusing it, and every run still passes the batch gates plus a human
    // passkey through the write path.
    const batchHumanGated = entry?.batchWriteMode === 'human-gated';
    const executable = status === 'supported' || batchHumanGated;
    const destructive = isDestructive(entry);
    return {
      id: operation.id,
      catalogId: operation.catalogId,
      ...(operation.package === undefined ? {} : { package: operation.package }),
      dependsOn: [...(operation.dependsOn ?? [])],
      resolvedOrder: order.get(operation.id) ?? 0,
      supportStatus: status,
      riskClass,
      requiresSeparateConfirmation: destructive,
      executable,
      plannedOnly: !executable,
      authorizable: executable && !destructive
    };
  });

  const lines = [
    'READ-ONLY DRY RUN: no npm pack, spawn, registry call, or write was performed.',
    `batch=${redact(manifest.batchId)} registry=${redact(manifest.registry.url)} account=${redact(manifest.registry.account)}`,
    `manifestHash=${manifestHash}`,
    'candidate artifact digest field: caller-provided SHA-256 of the exact T-12 frozen .tgz; no tarball was packed here.',
    'Actual native pack, freeze, no-repack proof, and Registry read-back are T-12/T-13.'
  ];
  for (const operation of operations) {
    const confirmation = operation.requiresSeparateConfirmation
      ? ' separate per-action confirmation required'
      : '';
    lines.push(
      `${operation.resolvedOrder}: ${operation.catalogId} risk=${operation.riskClass} status=${operation.supportStatus}${confirmation}`
    );
  }

  return {
    ok: true,
    readOnly: true,
    manifest,
    manifestHash,
    operations,
    report: `${lines.join('\n')}\n`
  };
}

export function authorizeWrite(request: AuthorizeWriteRequest): WriteGateResult {
  const secretField = findSecretTree(
    {
      manifestHash: request.manifestHash,
      operation: request.operation,
      candidateArtifactDigest: request.candidateArtifactDigest,
      capability: request.capability
    },
    ''
  );
  if (secretField !== undefined) {
    return policyFailure(secretField, 'contains a secret sentinel', secretField);
  }

  if (request.plan !== undefined) {
    const matching = request.plan.operations.find((operation) => operation.catalogId === request.operation);
    if (matching === undefined || !matching.authorizable) {
      return {
        ok: false,
        exitCode: EXIT_CODES.policyBlock,
        error: redact(`APPROVAL BLOCKED: field=operation ${matching === undefined ? 'is not in the plan' : 'is planned-only or unsupported'}`)
      };
    }
    if (matching.requiresSeparateConfirmation && request.destructiveActionConfirmed !== true) {
      return {
        ok: false,
        exitCode: EXIT_CODES.userActionRequired,
        error: 'APPROVAL BLOCKED: field=destructiveActionConfirmed a separate per-action confirmation is required'
      };
    }
  } else {
    const destructiveCatalogIds = request.destructiveCatalogIds ?? (request.catalog ?? NPM_COMMAND_CATALOG)
      .filter((entry) => isDestructive(entry))
      .map((entry) => entry.id);
    if (destructiveCatalogIds.includes(request.operation) && request.destructiveActionConfirmed !== true) {
      return {
        ok: false,
        exitCode: EXIT_CODES.userActionRequired,
        error: 'APPROVAL BLOCKED: field=destructiveActionConfirmed a separate per-action confirmation is required'
      };
    }
  }

  const validation = validateCapability(request.capability as ApprovalCapability, {
    manifestHash: request.manifestHash,
    operation: request.operation,
    candidateArtifactDigest: request.candidateArtifactDigest,
    now: request.now ?? new Date()
  });
  if (!validation.ok) return validation;
  return { ok: true };
}
