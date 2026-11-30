// SPDX-License-Identifier: GPL-3.0-or-later
import { EXIT_CODES } from './exit-codes.js';
import { containsSecret, redact } from './redact.js';

export const CONFIG_SCHEMA_VERSION = 1;

export interface Config {
  schemaVersion: number;
  registryUrl: string;
  keepassCliPath: string;
  databasePath: string;
  entryReference: string;
  browserEngine: string;
  profilePolicy: string;
  providerPreference: string;
  publishMode: string;
  trustPermission: string;
  writeConcurrency: number;
  /** Opt-in enablement gate for the real keyfile-only KeePassXC CLI read. Absence means off. */
  keepassRealAdapter?: boolean;
  /** Opt-in doctor probe boundary; omission means offline. */
  probeMode?: 'offline' | 'local';
}

export type ConfigRead = (path: string) => string | undefined;

const CONFIG_FIELD_ORDER = [
  'schemaVersion',
  'registryUrl',
  'keepassCliPath',
  'databasePath',
  'entryReference',
  'browserEngine',
  'profilePolicy',
  'providerPreference',
  'publishMode',
  'trustPermission',
  'writeConcurrency',
  'keepassRealAdapter',
  'probeMode'
] as const;

/** Serialize a validated config in the FR-C2 field order only. */
export function serializeConfig(config: Config): string {
  const ordered: Record<string, unknown> = {};
  for (const field of CONFIG_FIELD_ORDER) ordered[field] = config[field];
  return JSON.stringify(ordered, null, 2);
}

export type ConfigResult =
  | { ok: true; config: Config; effectiveConfigPath: string }
  | { ok: false; exitCode: number; error: string };

const ALLOWED_KEYS = new Set([
  'schemaVersion',
  'registryUrl',
  'keepassCliPath',
  'databasePath',
  'entryReference',
  'browserEngine',
  'profilePolicy',
  'providerPreference',
  'publishMode',
  'trustPermission',
  'writeConcurrency',
  'keepassRealAdapter',
  'probeMode'
]);

const SECRET_KEY_PATTERN = /(password|passwd|token|otp|privatekey|secret|cookie|assertion|credential|apikey|accesstoken|refreshtoken|bearer)/i;

// Enum values are inferred from the SPEC field contract; the source task brief does not enumerate them.
const ENUMS: Record<string, readonly string[]> = {
  browserEngine: ['chromium', 'firefox', 'webkit'],
  profilePolicy: ['managed', 'isolated'],
  providerPreference: ['passkey', 'external'],
  publishMode: ['stage', 'direct'],
  trustPermission: ['stage-only', 'publish'],
  probeMode: ['offline', 'local']
};

const DEFAULTS = Object.freeze({
  trustPermission: 'stage-only',
  writeConcurrency: 1
});

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizedKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isAbsolutePath(value: string): boolean {
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\');
}

function failure(exitCode: number, error: string): ConfigResult {
  return { ok: false, exitCode, error: redact(error) };
}

// Secret-bearing keys and secret-shaped values are rejected without ever echoing
// the source text. We must not rely on `redact` heuristics here: a plaintext that
// does not match a known token pattern (e.g. password "S3cretPlain!") would slip
// through unchanged and land on stderr/logs. Emit a constant marker instead.
function secretPolicyFailure(field: string): ConfigResult {
  return failure(EXIT_CODES.policyBlock, `CONFIG REJECTED: field=${field} value=[REDACTED]`);
}

function containsSecretInTree(value: unknown, field: string): ConfigResult | undefined {
  if (typeof value === 'string') {
    return containsSecret(value) ? secretPolicyFailure(field) : undefined;
  }
  if (Array.isArray(value)) {
    for (const [index, child] of value.entries()) {
      const found = containsSecretInTree(child, `${field}[${index}]`);
      if (found) return found;
    }
    return undefined;
  }
  if (isObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      const childField = field ? `${field}.${key}` : key;
      if (containsSecret(key)) {
        return secretPolicyFailure(childField);
      }
      const found = containsSecretInTree(child, childField);
      if (found) return found;
    }
    return undefined;
  }
  return undefined;
}

function validateObject(value: unknown): ConfigResult {
  const secretTree = containsSecretInTree(value, '');
  if (secretTree) return secretTree;

  if (!isObject(value)) {
    return failure(EXIT_CODES.usageError, 'CONFIG INVALID: field=config must be a JSON object');
  }

  for (const key of Object.keys(value)) {
    if (SECRET_KEY_PATTERN.test(normalizedKey(key))) {
      // Unconditionally redact: the value may be a non-pattern plaintext secret.
      return failure(
        EXIT_CODES.policyBlock,
        `CONFIG REJECTED: field=${key} is a secret-bearing key; value=[REDACTED]`
      );
    }
  }

  for (const key of Object.keys(value)) {
    const child = value[key];
    if (isObject(child)) {
      const nested = validateObject(child);
      if (!nested.ok) {
        return failure(
          nested.exitCode,
          nested.error.replace(/field=/, `field=${key}.`)
        );
      }
    }
  }

  for (const key of Object.keys(value)) {
    if (!ALLOWED_KEYS.has(key)) {
      return failure(EXIT_CODES.usageError, `CONFIG INVALID: field=${key} is not allowed in schemaVersion ${CONFIG_SCHEMA_VERSION}`);
    }
  }

  if (value.schemaVersion !== CONFIG_SCHEMA_VERSION) {
    return failure(
      EXIT_CODES.usageError,
      `CONFIG INVALID: field=schemaVersion must equal ${CONFIG_SCHEMA_VERSION}`
    );
  }

  const registryUrl = value.registryUrl;
  if (typeof registryUrl !== 'string' || !/^https:\/\/[^\s/]+(:\d+)?(\/.*)?$/.test(registryUrl)) {
    return failure(EXIT_CODES.usageError, 'CONFIG INVALID: field=registryUrl must be an https URL');
  }

  for (const field of ['keepassCliPath', 'databasePath'] as const) {
    const pathValue = value[field];
    if (typeof pathValue !== 'string' || pathValue.length === 0 || !isAbsolutePath(pathValue)) {
      return failure(EXIT_CODES.usageError, `CONFIG INVALID: field=${field} must be an absolute path`);
    }
  }

  const entryReference = value.entryReference;
  if (typeof entryReference !== 'string' || entryReference.trim().length === 0) {
    return failure(EXIT_CODES.usageError, 'CONFIG INVALID: field=entryReference must be a non-empty reference');
  }

  for (const [field, allowed] of Object.entries(ENUMS)) {
    if (value[field] === undefined && Object.hasOwn(DEFAULTS, field)) {
      value[field] = DEFAULTS[field as keyof typeof DEFAULTS];
    }
    const enumValue = value[field];
    // probeMode is optional: omission means offline and must stay undefined so
    // serialized configs for existing files remain byte-identical.
    if (field === 'probeMode' && enumValue === undefined) continue;
    if (typeof enumValue !== 'string' || !allowed.includes(enumValue)) {
      return failure(
        EXIT_CODES.usageError,
        `CONFIG INVALID: field=${field} must be one of ${allowed.join(', ')}`
      );
    }
  }

  if (value.writeConcurrency === undefined) {
    value.writeConcurrency = DEFAULTS.writeConcurrency;
  }
  if (value.writeConcurrency !== 1) {
    return failure(EXIT_CODES.usageError, 'CONFIG INVALID: field=writeConcurrency must equal 1');
  }

  // Explicit opt-in only. Absence is off and must not change serialized bytes;
  // every present-but-non-boolean value is a usage error (never coerced to true).
  if (value.keepassRealAdapter !== undefined && typeof value.keepassRealAdapter !== 'boolean') {
    return failure(EXIT_CODES.usageError, 'CONFIG INVALID: field=keepassRealAdapter must be a boolean');
  }

  if (value.publishMode === 'direct' && value.trustPermission === 'publish') {
    return failure(
      EXIT_CODES.usageError,
      'CONFIG INVALID: field=trustPermission is incompatible with publishMode=direct'
    );
  }

  return {
    ok: true,
    config: value as unknown as Config,
    effectiveConfigPath: effectiveConfigPath()
  };
}

export function effectiveConfigPath(override?: string): string {
  if (override !== undefined && override.length > 0) return override;
  const appData = redact(process.env.APPDATA ?? process.env.HOME ?? '');
  const separator = appData.endsWith('/') || appData.endsWith('\\') ? '' : '/';
  return `${appData}${separator}npm-passkey-publisher/config.json`;
}

export function validateConfigText(text: string, readFile: ConfigRead = () => undefined): ConfigResult {
  const source = text || readFile(effectiveConfigPath());
  if (!source) {
    return failure(EXIT_CODES.usageError, `CONFIG NOT FOUND: field=config; create ${effectiveConfigPath()}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    if (containsSecret(source)) {
      return secretPolicyFailure('config');
    }
    return failure(EXIT_CODES.usageError, 'CONFIG INVALID: field=config is not valid JSON');
  }

  return validateObject(parsed);
}
