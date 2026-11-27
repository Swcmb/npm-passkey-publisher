// SPDX-License-Identifier: GPL-3.0-or-later
import { EXIT_CODES } from './exit-codes.js';
import { containsSecret, redact } from './redact.js';

export const NPM_COMMAND_CATALOG_VERSION = 1;

export type NpmCommandFamily = 'metadata' | 'identity' | 'package';

export interface NpmCommandCatalogEntry {
  id: string;
  family: NpmCommandFamily;
  shapes: readonly (readonly string[])[];
  auth: 'none' | 'native-session';
  riskClass: 'read-only';
  batchable: boolean;
  oidcEligible: boolean;
  upstreamSourceRef: string;
  contractTestStatus: 'contract-tested';
}

export const NPM_COMMAND_CATALOG: readonly NpmCommandCatalogEntry[] = Object.freeze([
  Object.freeze({
    id: 'npm-version',
    family: 'metadata',
    shapes: Object.freeze([Object.freeze(['--version'])]),
    auth: 'none',
    riskClass: 'read-only',
    batchable: true,
    oidcEligible: false,
    upstreamSourceRef: 'npm CLI --version (npm 11.19.1 docs)',
    contractTestStatus: 'contract-tested'
  }),
  Object.freeze({
    id: 'npm-view-version',
    family: 'package',
    shapes: Object.freeze([Object.freeze(['view', '<package>', 'version'])]),
    auth: 'none',
    riskClass: 'read-only',
    batchable: true,
    oidcEligible: false,
    upstreamSourceRef: 'npm CLI view <package> version (npm 11.19.1 docs)',
    contractTestStatus: 'contract-tested'
  }),
  Object.freeze({
    id: 'npm-whoami',
    family: 'identity',
    shapes: Object.freeze([Object.freeze(['whoami'])]),
    auth: 'native-session',
    riskClass: 'read-only',
    batchable: false,
    oidcEligible: true,
    upstreamSourceRef: 'npm CLI whoami (npm 11.19.1 docs)',
    contractTestStatus: 'contract-tested'
  })
]);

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
  kind: 'pty-stub';
  verified: false;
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

export interface NpmExecRequest {
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  npmProcessRunner: NpmProcessRunner;
  mode?: 'managed' | 'manual-only';
  provider?: 'none' | 'passkey' | 'external';
  challenge?: NpmChallenge;
  providerScopeFactory?: NpmProviderScopeFactory;
}

export interface NpmExecSuccess {
  ok: true;
  exitCode: number;
  stdout: readonly string[];
  stderr: readonly string[];
  catalogEntryId?: string;
  verification: 'mock-or-contract-only';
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

const SECRET_ARG_NAMES = new Set([
  'password', 'password-file', 'passwd', 'pw', 'passphrase', 'secret',
  'token', 'otp', 'credential', 'auth', 'api-key', 'apikey', 'bearer', 'cookie'
]);

const SECRET_ENV_NAME_PATTERN = /(?:PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|OTP|CREDENTIAL|AUTH|API[-_]?KEY|BEARER|COOKIE|ASSERTION|PRIVATE[-_]?KEY|NPM_CONFIG)/i;

const ALLOWLISTED_ENV_NAMES = new Set<string>(NPM_CHILD_ENV_ALLOWLIST);

const KNOWN_CHALLENGE_KINDS = new Set(['none', 'native-session', 'passkey', 'external']);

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

function hasSecretArg(value: string): boolean {
  const flag = value.replace(/^--/, '').split('=', 1)[0]?.toLowerCase() ?? '';
  return SECRET_ARG_NAMES.has(flag);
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

function isManualOnly(request: NpmExecRequest): boolean {
  return request.mode === 'manual-only';
}

function outputLines(value: string | undefined): string[] {
  return (value ?? '')
    .split(/\r?\n/)
    .map((line) => redact(line.trim()))
    .filter((line) => line.length > 0);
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

    const manualOnly = isManualOnly(request);
    if (request.provider !== undefined && request.provider !== 'none') {
      return failure(
        EXIT_CODES.policyBlock,
        'NPM EXEC REJECTED: provider selection is disabled; manual-only mode never invokes broker automation',
        scope.snapshot
      );
    }
    if (request.challenge !== undefined) {
      if (!KNOWN_CHALLENGE_KINDS.has(request.challenge.kind)) {
        return failure(
          EXIT_CODES.policyBlock,
          'NPM EXEC REJECTED: unknown challenge fails closed; no manual fallback is attempted',
          scope.snapshot
        );
      }
      return failure(
        EXIT_CODES.policyBlock,
        'NPM EXEC REJECTED: challenge input is disabled; manual-only mode never invokes broker automation',
        scope.snapshot
      );
    }

    const catalogEntry = findCatalogEntry(request.args);
    if (!manualOnly && catalogEntry === undefined) {
      return failure(
        EXIT_CODES.policyBlock,
        `NPM EXEC REJECTED: unlisted command shape=${safeDetail(request.args.join(' '))} is not in npm command catalog version ${NPM_COMMAND_CATALOG_VERSION}`,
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
        launcher: {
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

    if ((result.exitCode ?? 0) !== 0) {
      const detail = redact(result.stderr || result.stdout || 'npm child process failed');
      return failure(
        EXIT_CODES.operationalFailure,
        `NPM EXEC OPERATIONAL FAILURE: ${detail}`,
        scope.snapshot
      );
    }

    return {
      ok: true,
      exitCode: EXIT_CODES.success,
      stdout: outputLines(result.stdout),
      stderr: outputLines(result.stderr),
      catalogEntryId: catalogEntry?.id,
      verification: 'mock-or-contract-only',
      manualGate: 'PENDING',
      note: manualOnly
        ? 'Manual-only pass-through: user-owned npm config behavior is retained as a disclosed risk; no broker/provider automation was invoked.'
        : 'Mock/contract result only; no real npm process, registry write, or authenticated challenge was executed.',
      providerScope: scope.snapshot
    };
  } finally {
    scope.dispose();
  }
}
