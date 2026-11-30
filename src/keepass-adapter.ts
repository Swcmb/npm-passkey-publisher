// SPDX-License-Identifier: GPL-3.0-or-later
import { EXIT_CODES } from './exit-codes.js';
import { containsSecret, redact } from './redact.js';

export const KPEX_PASSKEY_ATTRIBUTE_NAMES = Object.freeze([
  'KPEX_PASSKEY_PRIVATE_KEY_PEM',
  'KPEX_PASSKEY_CREDENTIAL_ID'
] as const);

export type KpexPasskeyAttributeName = typeof KPEX_PASSKEY_ATTRIBUTE_NAMES[number];

export type KeepassOperation =
  | 'version'
  | 'entry-metadata'
  | 'totp'
  | 'protected-attribute';

export type KeepassVerification =
  | 'fake-cli-contract'
  | 'mock-or-contract-only'
  | 'user-authorized-manual-gate';

export interface KeepassRoot {
  cliPath: string;
  databasePath: string;
  entryReference: string;
  keyfilePath?: string;
}

export interface KeepassCliCall {
  cliPath: string;
  argv: readonly string[];
  env: Readonly<Record<string, string>>;
}

export interface KeepassCliRunResult {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
}

export type KeepassCliRunner = (call: KeepassCliCall) => KeepassCliRunResult;

export type SecurePrompt = () => string | undefined;

export interface KeepassRequest {
  root: KeepassRoot;
  operation: KeepassOperation;
  argv?: readonly string[];
  env?: Readonly<Record<string, string>>;
  cli: KeepassCliRunner;
  securePrompt?: SecurePrompt;
  attribute?: string;
  unverifiedReadonlyExperiment?: boolean;
}

export interface KeepassResult {
  ok: true;
  exitCode: number;
  operation: KeepassOperation;
  stdout: readonly string[];
  readOnly: true;
  passkeyUse: 'disabled';
  verification: KeepassVerification;
  manualGate: 'PENDING';
  unverified: boolean;
  note: string;
}

export interface KeepassFailure {
  ok: false;
  exitCode: number;
  operation: KeepassOperation;
  error: string;
}

export type KeepassResultUnion = KeepassResult | KeepassFailure;

export interface KeepassAdapterOptions {
  verifiedOperations?: Partial<Record<KeepassOperation, boolean>>;
  unverifiedReadonlyExperiment?: boolean;
  verification?: KeepassVerification;
}

export interface KeepassAdapter {
  inspectEntry(request: KeepassRequest): KeepassResultUnion;
}

const REDACTED = '[REDACTED]';

const SECRET_ARG_NAMES = new Set([
  'password', 'password-file', 'passwd', 'pw', 'passphrase', 'secret', 'token', 'otp', 'credential'
]);

const SECRET_ENV_PATTERN = /^(?:KEEPASSXC_(?:PASSWORD|PASSWD|PW|PASSPHRASE)|KPEX_(?:UNLOCK_SECRET|PASSWORD|PASSWD|PW|PASSPHRASE|OTP|TOKEN)|.*(?:PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN))$/i;

const ALLOWED_ARGV = new Set([
  '--version', '-v',
  'show',
  '-k', '--key-file', '--no-password',
  '-a', '--attributes',
  '-q', '--quiet'
]);

// KeePassXC `show -a <name>` prints the named attribute in clear text, even without -s.
// redact() only masks known secret formats, not an arbitrary database password, so this
// denylist is the enforced guard and must run before any CLI call is created.
const PROTECTED_ATTRIBUTE_NAMES = new Set([
  'password', 'passphrase', 'secret', 'token', 'credential', 'credentials',
  'private key', 'private-key', 'privatekey', 'totp secret', 'otp secret'
]);

const LOGICAL_ATTRIBUTE_NAMES: Readonly<Record<string, string>> = Object.freeze({
  username: 'UserName',
  url: 'URL',
  notes: 'Notes'
});

function resolveAttributeName(attribute: string): string {
  return LOGICAL_ATTRIBUTE_NAMES[attribute.toLowerCase()] ?? attribute;
}

const DEFAULT_VERIFIED = Object.freeze({
  version: true,
  'entry-metadata': true,
  totp: false,
  'protected-attribute': false
} as const);

function hasSecretArg(value: string): boolean {
  const flag = value.replace(/^--/, '').split('=', 1)[0]?.toLowerCase() ?? '';
  return SECRET_ARG_NAMES.has(flag);
}

function failure(operation: KeepassOperation, exitCode: number, error: string): KeepassFailure {
  return { ok: false, exitCode, operation, error: redact(error) };
}

function safeDetail(value: string): string {
  if (containsSecret(value)) return REDACTED;
  return /^[A-Za-z0-9._/\\:-]+$/.test(value) ? value : REDACTED;
}

function isPasskeyAttribute(attribute: string | undefined): attribute is KpexPasskeyAttributeName {
  return attribute !== undefined && (KPEX_PASSKEY_ATTRIBUTE_NAMES as readonly string[]).includes(attribute);
}

function stdoutLines(stdout: string | undefined): string[] {
  return (stdout ?? '')
    .split(/\r?\n/)
    .map((line) => redact(line.trim()))
    .filter((line) => line.length > 0);
}

/**
 * Pure, injectable KeePassXC read-only adapter.
 *
 * Secure unlock input is obtained only from the injected `securePrompt()` callback and
 * lives for one operation. It is never copied into argv, child env, stdin, config,
 * logs, persistent state, or the returned result. The CLI boundary type has no stdin
 * field; CLI calls receive only `cliPath`, adapter-constructed read-only argv, and an
 * empty env object. Callers must inject an approved TTY/readPassword-style prompt;
 * live KeePassXC verification remains PENDING behind a user-authorized manual gate.
 */
export function createKeepassAdapter(options: KeepassAdapterOptions = {}): KeepassAdapter {
  const verified = { ...DEFAULT_VERIFIED, ...options.verifiedOperations };
  const verification = options.verification ?? 'mock-or-contract-only';

  return {
    inspectEntry(request: KeepassRequest): KeepassResultUnion {
      const operation = request.operation;
      const experimentEnabled = options.unverifiedReadonlyExperiment === true
        || request.unverifiedReadonlyExperiment === true;
      const argv = request.argv ?? [];
      const env = request.env ?? {};
      const keyfilePath = request.root.keyfilePath;
      const readsAttribute = operation === 'totp'
        || operation === 'protected-attribute'
        || request.attribute !== undefined;
      const resolvedAttribute = readsAttribute
        ? resolveAttributeName(request.attribute ?? (operation === 'totp' ? 'Totp' : 'Title'))
        : undefined;
      if (resolvedAttribute !== undefined && PROTECTED_ATTRIBUTE_NAMES.has(resolvedAttribute.toLowerCase())) {
        return failure(
          operation,
          EXIT_CODES.policyBlock,
          'KEEPASS REJECTED: protected attribute read is prohibited'
        );
      }

      if (argv.some((arg) => hasSecretArg(arg) || containsSecret(arg))) {
        return failure(
          operation,
          EXIT_CODES.policyBlock,
          `KEEPASS REJECTED: secret-bearing argv value=${REDACTED} is prohibited before CLI creation`
        );
      }
      if (Object.entries(env).some(([name, value]) => SECRET_ENV_PATTERN.test(name) || containsSecret(value))) {
        return failure(
          operation,
          EXIT_CODES.policyBlock,
          `KEEPASS REJECTED: secret-bearing child environment value=${REDACTED} is prohibited before CLI creation`
        );
      }
      const forbidden = argv.find((arg) => !ALLOWED_ARGV.has(arg));
      if (forbidden !== undefined) {
        return failure(
          operation,
          EXIT_CODES.policyBlock,
          `KEEPASS REJECTED: unsupported read-only argument=${safeDetail(forbidden)}`
        );
      }

      if (isPasskeyAttribute(request.attribute) && !experimentEnabled) {
        return failure(
          operation,
          EXIT_CODES.policyBlock,
          `KEEPASS REJECTED: ${request.attribute} read is an unverified read-only experiment and automatic use is disabled`
        );
      }

      if (operation !== 'version' && !keyfilePath && !request.securePrompt) {
        return failure(
          operation,
          EXIT_CODES.userActionRequired,
          'KEEPASS NEEDS_USER_ACTION: a documented secure interactive prompt is required for unlock'
        );
      }

      let secret: string | undefined;
      try {
        const version = request.cli({
          cliPath: request.root.cliPath,
          argv: ['--version'],
          env: {}
        });
        const versionLines = stdoutLines(version.stdout);
        if ((version.exitCode ?? 0) !== 0 || versionLines.length === 0) {
          return failure(
            operation,
            EXIT_CODES.operationalFailure,
            redact(version.stderr ?? 'KeePassXC CLI version was not verified')
          );
        }

        if (operation === 'version') {
          return {
            ok: true,
            exitCode: EXIT_CODES.success,
            operation,
            stdout: versionLines,
            readOnly: true,
            passkeyUse: 'disabled',
            verification,
            manualGate: 'PENDING',
            unverified: false,
            note: 'Detection only; no database was opened.'
          };
        }

        if (operation === 'totp' && !verified.totp) {
          return failure(
            operation,
            EXIT_CODES.operationalFailure,
            'KEEPASS UNVERIFIED: TOTP read requires explicit verified fake-CLI behavior'
          );
        }
        if (operation === 'protected-attribute' && !verified['protected-attribute']) {
          return failure(
            operation,
            EXIT_CODES.operationalFailure,
            'KEEPASS UNVERIFIED: protected-attribute read requires explicit verified fake-CLI behavior'
          );
        }

        if (!keyfilePath) {
          secret = request.securePrompt?.();
          if (!secret) {
            return failure(
              operation,
              EXIT_CODES.userActionRequired,
              'KEEPASS NEEDS_USER_ACTION: secure interactive prompt did not return an unlock secret'
            );
          }
        }

        const showArgv = ['show'];
        if (keyfilePath) {
          showArgv.push('-k', keyfilePath, '--no-password');
        }
        if (resolvedAttribute !== undefined) {
          showArgv.push('-a', resolvedAttribute);
        }
        showArgv.push(request.root.databasePath, request.root.entryReference);

        const show = request.cli({
          cliPath: request.root.cliPath,
          argv: showArgv,
          env: {}
        });
        if ((show.exitCode ?? 0) !== 0) {
          return failure(
            operation,
            EXIT_CODES.operationalFailure,
            redact(show.stderr ?? 'KeePassXC read-only entry inspection failed')
          );
        }

        return {
          ok: true,
          exitCode: EXIT_CODES.success,
          operation,
          stdout: stdoutLines(show.stdout),
          readOnly: true,
          passkeyUse: 'disabled',
          verification,
          manualGate: 'PENDING',
          unverified: isPasskeyAttribute(request.attribute),
          note: isPasskeyAttribute(request.attribute)
            ? 'Unverified read-only experiment; not used for provider selection or authentication.'
            : 'Mock/contract result only; no real database was opened.'
        };
      } catch (error) {
        return failure(
          operation,
          EXIT_CODES.operationalFailure,
          `KEEPASS OPERATIONAL FAILURE: ${error instanceof Error ? error.message : String(error)}`
        );
      } finally {
        secret = undefined;
      }
    }
  };
}
