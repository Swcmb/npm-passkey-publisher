// SPDX-License-Identifier: GPL-3.0-or-later
import { EXIT_CODES } from './exit-codes.js';
import { containsSecret, redact } from './redact.js';

// The catalog is intentionally partial. No universal-coverage claim is made.
export const NPM_COMMAND_CATALOG_VERSION = 2;

export type NpmCommandFamily =
  | 'metadata'
  | 'identity'
  | 'profile'
  | 'two-factor'
  | 'package'
  | 'stage'
  | 'trust'
  | 'tokens'
  | 'owners'
  | 'teams'
  | 'organizations'
  | 'registry-reads';

export type NpmCommandSupportStatus = 'supported' | 'unsupported';

export type NpmCommandAuthRequirement = 'none' | 'native-session' | 'native-oidc' | 'user';

export type NpmCommandRiskClass = 'read-only' | 'state-changing' | 'destructive';

export type NpmCommandContractTestStatus = 'contract-tested' | 'not-applicable-unsupported';

export interface NpmCommandCatalogEntry {
  id: string;
  family: NpmCommandFamily;
  status: NpmCommandSupportStatus;
  shapes: readonly (readonly string[])[];
  auth: NpmCommandAuthRequirement;
  riskClass: NpmCommandRiskClass;
  batchable: boolean;
  oidcEligible: boolean;
  upstreamSourceRef: string;
  contractTestStatus: NpmCommandContractTestStatus;
  /**
   * Batch-only execution capability. A shape carrying this stays globally
   * `unsupported` — `findManagedNpmCommand` still refuses it, so the ordinary
   * `exec` route can never run it — but the batch planner may treat it as
   * executable behind the batch write gates plus a human passkey.
   */
  readonly batchWriteMode?: 'human-gated';
}

const NPM_CLI_DOCS_REF = '(npm 11.19.1 docs)';

function entry(
  id: string,
  family: NpmCommandFamily,
  status: NpmCommandSupportStatus,
  shapes: readonly (readonly string[])[],
  auth: NpmCommandAuthRequirement,
  riskClass: NpmCommandRiskClass,
  batchable: boolean,
  oidcEligible: boolean,
  docsPage: string,
  commandRef: string,
  contractTestStatus: NpmCommandContractTestStatus = status === 'supported' ? 'contract-tested' : 'not-applicable-unsupported',
  batchWriteMode?: 'human-gated'
): NpmCommandCatalogEntry {
  return Object.freeze({
    id,
    family,
    status,
    shapes: Object.freeze(shapes.map((shape) => Object.freeze([...shape]))),
    auth,
    riskClass,
    batchable,
    oidcEligible,
    upstreamSourceRef: `npm CLI ${commandRef} ${NPM_CLI_DOCS_REF} https://docs.npmjs.com/cli/v11/commands/${docsPage}`,
    contractTestStatus,
    ...(batchWriteMode === undefined ? {} : { batchWriteMode })
  });
}

export const NPM_COMMAND_CATALOG: readonly NpmCommandCatalogEntry[] = Object.freeze([
  entry('npm-version', 'metadata', 'supported', [['--version']], 'none', 'read-only', true, false, 'npm', '--version'),
  entry('npm-view-version', 'registry-reads', 'supported', [['view', '<package>', 'version']], 'none', 'read-only', true, false, 'npm-view', 'view <package> version'),
  entry('npm-whoami', 'identity', 'supported', [['whoami']], 'native-session', 'read-only', false, true, 'npm-whoami', 'whoami'),

  entry('npm-profile', 'profile', 'unsupported', [['profile', 'set', '<field>', '<value>']], 'native-session', 'state-changing', false, false, 'npm-profile', 'profile'),
  entry('npm-2fa', 'two-factor', 'unsupported', [['2fa', 'enable']], 'native-session', 'state-changing', false, false, 'npm-2fa', '2fa'),
  entry('npm-publish', 'package', 'unsupported', [['publish']], 'native-session', 'destructive', false, true, 'npm-publish', 'publish'),
  entry('npm-unpublish', 'package', 'unsupported', [['unpublish', '<package>']], 'native-session', 'destructive', false, false, 'npm-unpublish', 'unpublish <package>'),
  entry('npm-deprecate', 'package', 'unsupported', [['deprecate', '<package>@<version>', '<message>']], 'native-session', 'state-changing', false, false, 'npm-deprecate', 'deprecate'),
  entry('npm-dist-tag', 'package', 'unsupported', [['dist-tag', 'add', '<package>@<version>', '<tag>']], 'native-session', 'state-changing', false, false, 'npm-dist-tag', 'dist-tag'),
  entry('npm-access', 'package', 'unsupported', [['access', 'set', 'public', '<package>']], 'native-session', 'state-changing', false, false, 'npm-access', 'access'),
  entry('npm-stage-list', 'stage', 'unsupported', [['stage', 'list']], 'native-session', 'read-only', true, false, 'npm-stage', 'stage list'),
  entry('npm-stage-inspect', 'stage', 'unsupported', [['stage', 'view', '<stage-id>']], 'native-session', 'read-only', false, false, 'npm-stage', 'stage view'),
  entry('npm-stage-approve', 'stage', 'unsupported', [['stage', 'approve', '<stage-id>']], 'user', 'state-changing', false, false, 'npm-stage', 'stage approve', 'not-applicable-unsupported', 'human-gated'),
  entry('npm-stage-reject', 'stage', 'unsupported', [['stage', 'reject', '<stage-id>']], 'user', 'destructive', false, false, 'npm-stage', 'stage reject'),
  entry('npm-stage-download', 'stage', 'unsupported', [['stage', 'download', '<stage-id>']], 'native-session', 'read-only', false, false, 'npm-stage', 'stage download'),
  entry('npm-trust-apply', 'trust', 'unsupported', [
    ['trust', 'github', '--file', '<f>', '--repository', '<r>', '--allow-stage-publish'],
    ['trust', 'github', '<package>', '--file', '<f>', '--repository', '<r>', '--allow-stage-publish']
  ], 'native-oidc', 'state-changing', false, false, 'npm-trust', 'trust github'),
  entry('npm-trust-list', 'trust', 'unsupported', [['trust', 'list']], 'native-session', 'read-only', true, false, 'npm-trust', 'trust list'),
  entry('npm-trust-revoke', 'trust', 'unsupported', [['trust', 'revoke', '<package>', '--id', '<trust-id>']], 'user', 'destructive', false, false, 'npm-trust', 'trust revoke'),
  entry('npm-token', 'tokens', 'unsupported', [['token', 'list']], 'native-session', 'read-only', false, false, 'npm-token', 'token'),
  entry('npm-owner', 'owners', 'unsupported', [['owner', 'ls', '<package>']], 'native-session', 'read-only', true, false, 'npm-owner', 'owner'),
  entry('npm-team', 'teams', 'unsupported', [['team', 'create', '<team>']], 'native-session', 'state-changing', false, false, 'npm-team', 'team'),
  entry('npm-org', 'organizations', 'unsupported', [['org', 'members', 'ls', '<org>']], 'native-session', 'read-only', true, false, 'npm-org', 'org'),
  entry('npm-view-dist-tags', 'registry-reads', 'unsupported', [['view', '<package>', 'dist-tags']], 'none', 'read-only', true, false, 'npm-view', 'view <package> dist-tags')
]);

export function validateNpmCommandCatalog(
  catalog: readonly NpmCommandCatalogEntry[] = NPM_COMMAND_CATALOG
): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();

  for (const item of catalog) {
    if (ids.has(item.id)) problems.push(`duplicate catalog id: ${item.id}`);
    ids.add(item.id);

    if (!item.id) problems.push('missing catalog id');
    if (!item.family) problems.push(`missing family: ${item.id}`);
    if (item.status !== 'supported' && item.status !== 'unsupported') problems.push(`invalid status: ${item.id}`);
    if (!Array.isArray(item.shapes) || item.shapes.length === 0) {
      problems.push(`missing shapes: ${item.id}`);
    } else {
      for (const shape of item.shapes) {
        if (!Array.isArray(shape) || shape.length === 0 || shape.some((part) => typeof part !== 'string' || part.length === 0)) {
          problems.push(`invalid shape: ${item.id}`);
        }
      }
    }
    if (!['none', 'native-session', 'native-oidc', 'user'].includes(item.auth)) problems.push(`invalid auth: ${item.id}`);
    if (!['read-only', 'state-changing', 'destructive'].includes(item.riskClass)) problems.push(`invalid riskClass: ${item.id}`);
    if (typeof item.batchable !== 'boolean' || typeof item.oidcEligible !== 'boolean') problems.push(`invalid batch/oidc flags: ${item.id}`);
    if (!/^npm CLI .+ \(npm \d+\.\d+\.\d+ docs\) https:\/\/docs\.npmjs\.com\/cli\/v11\/commands\/[a-z0-9-]+$/.test(item.upstreamSourceRef)) problems.push(`invalid upstreamSourceRef: ${item.id}`);
    if (!['contract-tested', 'not-applicable-unsupported'].includes(item.contractTestStatus)) problems.push(`invalid contractTestStatus: ${item.id}`);
    if (item.status === 'supported' && item.contractTestStatus !== 'contract-tested') problems.push(`supported entry lacks contract test: ${item.id}`);
    if (item.status === 'unsupported' && item.contractTestStatus !== 'not-applicable-unsupported') problems.push(`unsupported entry claims contract test: ${item.id}`);
  }

  return problems;
}

export const NPM_CHILD_ENV_ALLOWLIST: readonly string[] = Object.freeze([
  'PATH',
  'PATHEXT',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'TMPDIR',
  'TEMP',
  'TMP',
  'TERM',
  'CI',
  'GITHUB_ACTIONS',
  'RUNNER_TEMP',
  'SYSTEMROOT',
  'COMSPEC'
]);

export interface NpmExecLauncher {
  kind: 'pty-stub' | 'real-pty';
  verified: boolean;
  note: string;
}

export interface NpmExecBrokerAutomation {
  challengeInspection: boolean;
  providerSelection: boolean;
  authAutomation: boolean;
}

export interface NpmProcessOptions {
  globalConfigAccess: 'none';
  configMutation: 'forbidden';
  manualOnly: boolean;
  brokerAutomation: NpmExecBrokerAutomation;
  launcher: NpmExecLauncher;
  providerScope: NpmProviderScopeSnapshot;
}

export interface NpmProcessCall {
  command: 'npm';
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  options: NpmProcessOptions;
}

export interface NpmProcessResult {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
}

export type NpmProcessRunner = (
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  options: NpmProcessOptions
) => NpmProcessResult;

export interface NpmProviderScopeSnapshot {
  provider: 'none';
  challengeId: undefined;
  scopeToken: string;
  disposed: boolean;
}

export interface NpmProviderScope {
  snapshot: NpmProviderScopeSnapshot;
  dispose: () => void;
}

export type NpmProviderScopeFactory = () => NpmProviderScope;

export interface NpmChallenge {
  kind: string;
}

export type NpmActionDestructiveness = 'non-destructive' | 'destructive';

export interface NpmActionConfirmationFields {
  action: string;
  package: string;
  account: string;
  registry: string;
  effect: string;
  destructiveness: NpmActionDestructiveness;
}

export interface NpmActionConfirmation extends NpmActionConfirmationFields {
  token: string;
  fingerprint: string;
}

export interface NpmExecRequest {
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  npmProcessRunner: NpmProcessRunner;
  mode?: 'managed' | 'manual-only';
  provider?: 'none' | 'passkey' | 'external';
  challenge?: NpmChallenge;
  confirmation?: NpmActionConfirmation;
  providerScopeFactory?: NpmProviderScopeFactory;
  /**
   * Opt-in execution class. Defaults to 'recorded' (fail-closed). 'real-local'
   * means the injected runner launches a real local npm process through the
   * PTY path; it NEVER implies Registry authentication, a passkey ceremony,
   * or an authenticated write. Catalog-only read-only shapes remain enforced
   * in both modes.
   */
  executionMode?: 'recorded' | 'real-local';
}

export interface NpmExecSuccess {
  ok: true;
  exitCode: number;
  stdout: readonly string[];
  stderr: readonly string[];
  catalogEntryId?: string;
  verification: 'mock-or-contract-only' | 'real-local-process';
  manualGate: 'PENDING';
  note: string;
  providerScope: NpmProviderScopeSnapshot;
}

export interface NpmExecFailure {
  ok: false;
  exitCode: number;
  error: string;
  providerScope: NpmProviderScopeSnapshot;
}

export type NpmExecResult = NpmExecSuccess | NpmExecFailure;

const REDACTED = '[REDACTED]';

const SECRET_FLAG_PATTERN = /^(?:password|password-file|passwd|pw|passphrase|secret|token|otp|credential|auth(?:|-type|-token)|api[-_]?key|bearer|cookie|userconfig|proxy|registry|cache|ca|cert|key|https-key|sso|scope|otp)$/i;

const SECRET_ENV_NAME_PATTERN = /(?:PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|OTP|CREDENTIAL|AUTH|API[-_]?KEY|BEARER|COOKIE|ASSERTION|PRIVATE[-_]?KEY|NPM_CONFIG)/i;

const ALLOWLISTED_ENV_NAMES = new Set<string>(NPM_CHILD_ENV_ALLOWLIST);

const SAFE_CHALLENGE_KINDS = new Set(['none', 'native-session']);

const UNSUPPORTED_CHALLENGE_KINDS = new Set(['passkey', 'external']);

const ACTION_CONFIRMATION_TOKEN = 'action-confirmation-token';

function failure(
  exitCode: number,
  error: string,
  providerScope: NpmProviderScopeSnapshot
): NpmExecFailure {
  return { ok: false, exitCode, error: redact(error), providerScope };
}

function emptyScope(): NpmProviderScope {
  const snapshot: NpmProviderScopeSnapshot = {
    provider: 'none',
    challengeId: undefined,
    scopeToken: 'noop-scope',
    disposed: false
  };
  return {
    snapshot,
    dispose: () => {
      snapshot.disposed = true;
    }
  };
}

function confirmationFingerprint(fields: NpmActionConfirmationFields): string {
  return [
    fields.action,
    fields.package,
    fields.account,
    fields.registry,
    fields.effect,
    fields.destructiveness
  ].join('|');
}

export function createActionConfirmation(fields: NpmActionConfirmationFields): NpmActionConfirmation {
  return Object.freeze({
    ...fields,
    token: ACTION_CONFIRMATION_TOKEN,
    fingerprint: confirmationFingerprint(fields)
  });
}

function actionForArgs(args: readonly string[]): string {
  return args.find((arg) => !arg.startsWith('-')) ?? args[0] ?? '';
}

function isActionConfirmationValid(
  confirmation: NpmActionConfirmation | undefined,
  args: readonly string[]
): boolean {
  if (confirmation === undefined) return false;
  const fields: NpmActionConfirmationFields = {
    action: confirmation.action,
    package: confirmation.package,
    account: confirmation.account,
    registry: confirmation.registry,
    effect: confirmation.effect,
    destructiveness: confirmation.destructiveness
  };
  const required = [fields.action, fields.package, fields.account, fields.registry, fields.effect];
  if (required.some((value) => typeof value !== 'string' || value.trim().length === 0)) return false;
  if (!/^https:\/\/[^\s/]+(:\d+)?(\/.*)?$/.test(fields.registry)) return false;
  if (fields.destructiveness !== 'destructive' && fields.destructiveness !== 'non-destructive') return false;
  if (confirmation.token !== ACTION_CONFIRMATION_TOKEN) return false;
  if (confirmation.fingerprint !== confirmationFingerprint(fields)) return false;
  return confirmation.action === actionForArgs(args);
}

function hasSecretArg(value: string): boolean {
  if (containsSecret(value)) return true;
  const flag = value
    .replace(/^-{1,2}/, '')
    .split('=', 1)[0]
    ?.toLowerCase()
    .replace(/_/g, '-') ?? '';
  if (SECRET_FLAG_PATTERN.test(flag)) return true;
  if (flag.length === 1 || /^[a-z]{2,4}$/.test(flag)) {
    return flag.includes('p') || flag.includes('t') || flag.includes('a') || flag.includes('k');
  }
  return false;
}

function safeDetail(value: string): string {
  if (containsSecret(value)) return REDACTED;
  return /^[A-Za-z0-9._/\\:@-]+$/.test(value) ? value : REDACTED;
}

function sameShape(args: readonly string[], shape: readonly string[]): boolean {
  if (args.length !== shape.length) return false;
  return shape.every((segment, index) => {
    const value = args[index] ?? '';
    if (segment === '<package>') {
      return /^(?:@[A-Za-z0-9._-]+\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);
    }
    return segment === value;
  });
}

function findCatalogEntry(args: readonly string[]): NpmCommandCatalogEntry | undefined {
  return NPM_COMMAND_CATALOG.find((entry) => entry.shapes.some((shape) => sameShape(args, shape)));
}

export function findManagedNpmCommand(args: readonly string[]): NpmCommandCatalogEntry | undefined {
  const entry = findCatalogEntry(args);
  return entry?.status === 'supported' ? entry : undefined;
}

function outputLines(value: string | undefined): string[] {
  return (value ?? '')
    .split(/\r?\n/)
    .map((line) => redact(line.trim()))
    .filter((line) => line.length > 0);
}

/** Single-source note text for each execution class; avoids nested ternaries. */
function execSuccessNote(realLocal: boolean, manualOnly: boolean): string {
  if (realLocal) {
    return 'Real local npm process executed through the opt-in PTY runner (catalog-only, read-only shapes). No Registry authentication, passkey ceremony, config mutation, or authenticated write was performed.';
  }
  if (manualOnly) {
    return 'Manual-only pass-through: exact per-action confirmation accepted; user-owned npm config behavior is retained as a disclosed risk; no broker/provider automation was invoked.';
  }
  return 'Mock/contract result only; no real npm process, registry write, or authenticated challenge was executed.';
}

function publicExitCode(childExitCode: number): number {
  if (childExitCode === EXIT_CODES.success) return EXIT_CODES.success;
  if (childExitCode === EXIT_CODES.usageError) return EXIT_CODES.usageError;
  if (childExitCode === EXIT_CODES.policyBlock) return EXIT_CODES.policyBlock;
  if (childExitCode === EXIT_CODES.userActionRequired) return EXIT_CODES.userActionRequired;
  return EXIT_CODES.operationalFailure;
}

/**
 * Pure, injectable managed npm process boundary.
 *
 * No real npm process, registry call, OIDC exchange, KeePassXC action, PTY,
 * or global/user npm config read or write occurs here. The injected runner is
 * the only side-effect surface. Provider state is scoped to one call and
 * disposed in `finally`; real interactive PTY behavior remains a later
 * manually verified capability.
 */
export function runNpmExec(request: NpmExecRequest): NpmExecResult {
  const createScope = request.providerScopeFactory ?? emptyScope;
  const scope = createScope();
  const automationOff: NpmExecBrokerAutomation = Object.freeze({
    challengeInspection: false,
    providerSelection: false,
    authAutomation: false
  });

  try {
    if (!Array.isArray(request.args) || request.args.length === 0) {
      return failure(
        EXIT_CODES.usageError,
        'NPM EXEC REJECTED: args must be a non-empty allowlisted npm argument vector',
        scope.snapshot
      );
    }
    if (request.args.some((arg) => hasSecretArg(arg) || containsSecret(arg))) {
      return failure(
        EXIT_CODES.policyBlock,
        `NPM EXEC REJECTED: secret-bearing argv value=${REDACTED} is prohibited before process creation`,
        scope.snapshot
      );
    }

    const envEntries = Object.entries(request.env ?? {});
    for (const [name, value] of envEntries) {
      if (SECRET_ENV_NAME_PATTERN.test(name) || containsSecret(value)) {
        return failure(
          EXIT_CODES.policyBlock,
          `NPM EXEC REJECTED: secret-bearing child environment value=${REDACTED} is prohibited before process creation`,
          scope.snapshot
        );
      }
      if (!ALLOWLISTED_ENV_NAMES.has(name)) {
        return failure(
          EXIT_CODES.policyBlock,
          `NPM EXEC REJECTED: non-allowlisted child environment name=${safeDetail(name)}`,
          scope.snapshot
        );
      }
    }

    const manualOnly = request.mode === 'manual-only';
    const realLocal = request.executionMode === 'real-local';
    // A real local process must never be combined with manual-only pass-through:
    // that mode intentionally retains user-owned npm config behavior, so a
    // real process there could touch global/user config. Fail closed.
    if (realLocal && manualOnly) {
      return failure(
        EXIT_CODES.policyBlock,
        'NPM EXEC REJECTED: real-local execution cannot be combined with manual-only pass-through',
        scope.snapshot
      );
    }
    if (request.provider !== undefined && request.provider !== 'none') {
      return failure(
        EXIT_CODES.policyBlock,
        'NPM EXEC REJECTED: provider selection is disabled; manual-only mode never invokes broker automation',
        scope.snapshot
      );
    }
    if (request.challenge !== undefined) {
      if (SAFE_CHALLENGE_KINDS.has(request.challenge.kind)) {
        // Documented safe interactive path: no broker challenge inspection or provider automation.
      } else if (UNSUPPORTED_CHALLENGE_KINDS.has(request.challenge.kind)) {
        return failure(
          EXIT_CODES.policyBlock,
          'NPM EXEC REJECTED: challenge requires broker automation and is disabled; no manual fallback is attempted',
          scope.snapshot
        );
      } else {
        return failure(
          EXIT_CODES.policyBlock,
          'NPM EXEC REJECTED: unknown challenge fails closed; no manual fallback is attempted',
          scope.snapshot
        );
      }
    }

    const catalogEntry = findManagedNpmCommand(request.args);
    if (!manualOnly) {
      if (catalogEntry === undefined) {
        return failure(
          EXIT_CODES.policyBlock,
          `NPM EXEC REJECTED: unlisted or unsupported command shape=${safeDetail(request.args.join(' '))} is not allowed by npm command catalog version ${NPM_COMMAND_CATALOG_VERSION}`,
          scope.snapshot
        );
      }
    } else if (!isActionConfirmationValid(request.confirmation, request.args)) {
      return failure(
        EXIT_CODES.userActionRequired,
        'NPM EXEC NEEDS_USER_ACTION: exact per-action confirmation is required before manual-only pass-through',
        scope.snapshot
      );
    }

    const childEnv: Record<string, string> = {};
    for (const [name, value] of envEntries) {
      if (ALLOWLISTED_ENV_NAMES.has(name)) childEnv[name] = value;
    }

    let result: NpmProcessResult;
    try {
      result = request.npmProcessRunner(request.args, childEnv, {
        globalConfigAccess: 'none',
        configMutation: 'forbidden',
        manualOnly,
        brokerAutomation: automationOff,
        launcher: realLocal
          ? {
              kind: 'real-pty',
              verified: true,
              note: 'Opt-in real local npm process via node-pty; TTY semantics preserved. Not a Registry-authenticated operation.'
            }
          : {
              kind: 'pty-stub',
              verified: false,
              note: 'Typed stub only; real interactive PTY/launcher behavior is a later manually verified capability.'
            },
        providerScope: scope.snapshot
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return failure(
        EXIT_CODES.operationalFailure,
        `NPM EXEC OPERATIONAL FAILURE: ${message}`,
        scope.snapshot
      );
    }

    const childExitCode = result.exitCode ?? 0;
    const exitCode = publicExitCode(childExitCode);
    if (exitCode !== EXIT_CODES.success) {
      const detail = redact(result.stderr || result.stdout || 'npm child process failed');
      return failure(
        exitCode,
        `NPM EXEC CHILD EXIT ${childExitCode}: ${detail}`,
        scope.snapshot
      );
    }

    return {
      ok: true,
      exitCode: EXIT_CODES.success,
      stdout: outputLines(result.stdout),
      stderr: outputLines(result.stderr),
      catalogEntryId: catalogEntry?.id,
      verification: realLocal ? 'real-local-process' : 'mock-or-contract-only',
      manualGate: 'PENDING',
      note: execSuccessNote(realLocal, manualOnly),
      providerScope: scope.snapshot
    };
  } finally {
    scope.dispose();
  }
}
