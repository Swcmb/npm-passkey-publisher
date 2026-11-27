// SPDX-License-Identifier: GPL-3.0-or-later
import { EXIT_CODES } from './exit-codes.js';
import { redact } from './redact.js';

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
}

export type ConfigRead = (path: string) => string | undefined;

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
  'writeConcurrency'
]);

const SECRET_KEY_PATTERN = /(password|passwd|token|otp|privatekey|secret|cookie|assertion|credential|apikey|accesstoken|refreshtoken|bearer)/i;
const VALUE_SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]*/g,
  /ghp_[A-Za-z0-9]*/g,
  /github_pat_[A-Za-z0-9_]*/g,
  /AIza[A-Za-z0-9_-]*/g,
  /AKIA[A-Za-z0-9]*/g,
  /xox[baprs]-[A-Za-z0-9-]*/g,
  /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g
];

const ENUMS: Record<string, readonly string[]> = {
  browserEngine: ['chromium', 'firefox', 'webkit'],
  profilePolicy: ['managed', 'isolated'],
  providerPreference: ['passkey', 'external'],
  publishMode: ['stage', 'direct'],
  trustPermission: ['stage-only', 'publish']
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizedKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function hasSecretSentinel(value: string): boolean {
  return VALUE_SECRET_PATTERNS.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(value);
  });
}

function isAbsolutePath(value: string): boolean {
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\');
}

function failure(exitCode: number, error: string): ConfigResult {
  return { ok: false, exitCode, error: redact(error) };
}

function validateObject(value: unknown): ConfigResult {
  if (!isObject(value)) {
    return failure(EXIT_CODES.usageError, 'CONFIG INVALID: field=config must be a JSON object');
  }

  for (const key of Object.keys(value)) {
    if (SECRET_KEY_PATTERN.test(normalizedKey(key))) {
      const secretValue = typeof value[key] === 'string' ? value[key] as string : undefined;
      return failure(
        EXIT_CODES.policyBlock,
        `CONFIG REJECTED: field=${key} is a secret-bearing key${secretValue === undefined ? '' : `; value=${redact(secretValue)}`}`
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
    const enumValue = value[field];
    if (typeof enumValue !== 'string' || !allowed.includes(enumValue)) {
      return failure(
        EXIT_CODES.usageError,
        `CONFIG INVALID: field=${field} must be one of ${allowed.join(', ')}`
      );
    }
  }

  if (value.writeConcurrency !== 1) {
    return failure(EXIT_CODES.usageError, 'CONFIG INVALID: field=writeConcurrency must equal 1');
  }

  if (value.publishMode === 'direct' && value.trustPermission === 'publish') {
    return failure(
      EXIT_CODES.usageError,
      'CONFIG INVALID: field=trustPermission is incompatible with publishMode=direct'
    );
  }

  for (const [field, fieldValue] of Object.entries(value)) {
    if (typeof fieldValue === 'string' && hasSecretSentinel(fieldValue)) {
      return failure(EXIT_CODES.policyBlock, `CONFIG REJECTED: field=${field} contains a secret sentinel; value=${redact(fieldValue)}`);
    }
  }

  return {
    ok: true,
    config: value as unknown as Config,
    effectiveConfigPath: resolveEffectiveConfigPath()
  };
}

function resolveEffectiveConfigPath(): string {
  const appData = process.env.APPDATA ?? process.env.HOME ?? '';
  const separator = appData.endsWith('/') || appData.endsWith('\\') ? '' : '/';
  return `${appData}${separator}npm-passkey-publisher/config.json`;
}

export function validateConfigText(text: string, readFile: ConfigRead = () => undefined): ConfigResult {
  const source = text || readFile('');
  if (!source) {
    return failure(EXIT_CODES.usageError, 'CONFIG NOT FOUND: field=config has no contents');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return failure(EXIT_CODES.usageError, 'CONFIG INVALID: field=config is not valid JSON');
  }

  return validateObject(parsed);
}
