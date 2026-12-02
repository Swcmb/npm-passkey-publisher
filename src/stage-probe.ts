// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Read-only Stage probe.
 *
 * Reads one staged artifact's facts from the Registry so the approve path can
 * prove it is about to approve the exact thing an operator approved. This is a
 * read: it runs `npm stage view <id> --json` and nothing else.
 *
 * The response shape below is not guessed — it is the observed output of
 * npm 11.19.1 for a real staged package:
 *
 *   { id, packageName, version, tag, createdAt, actor, actorType, access,
 *     shasum, status }
 *
 * `npm stage download` is deliberately NOT used: on npm 11.19.1 it aborts on a
 * BOM parse error and writes nothing, so byte identity is proven by comparing
 * the staged `shasum` against the local artifact instead of downloading.
 *
 * Fail-closed: a missing field, a wrong type, a secret sentinel or unparseable
 * output yields `undefined`/an error, never a partially-filled sample.
 */
import type { NpmProcessOptions, NpmProcessRunner } from './npm-exec.js';
import { containsSecret, redact } from './redact.js';

export interface StageSample {
  readonly stageId: string;
  readonly packageName: string;
  readonly version: string;
  /** Registry-reported SHA-1 of the staged bytes (npm's `shasum`). */
  readonly shasum: string;
  /** Registry lifecycle state, passed through verbatim (e.g. `validating`). */
  readonly status: string;
}

export class StageProbeUnavailableError extends Error {
  public constructor(message: string) {
    super(redact(message));
    this.name = 'StageProbeUnavailableError';
  }
}

const READ_OPTIONS: NpmProcessOptions = Object.freeze({
  globalConfigAccess: 'none',
  configMutation: 'forbidden',
  manualOnly: false,
  brokerAutomation: Object.freeze({
    challengeInspection: false,
    providerSelection: false,
    authAutomation: false
  }),
  launcher: Object.freeze({ kind: 'pty-stub', verified: false, note: 'read-only stage probe' }),
  providerScope: Object.freeze({
    provider: 'none',
    challengeId: undefined,
    scopeToken: '',
    disposed: true
  })
});

const SHA1_HEX = /^[0-9a-f]{40}$/;

function field(source: Record<string, unknown>, name: string): string {
  const value = source[name];
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) {
    throw new StageProbeUnavailableError(`stage view response is missing a usable ${name}`);
  }
  if (containsSecret(value)) {
    throw new StageProbeUnavailableError(`stage view response ${name} looked like a secret`);
  }
  return value;
}

/** Parse one `npm stage view --json` document. Throws on any shape deviation. */
export function parseStageViewJson(text: string | undefined): StageSample {
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new StageProbeUnavailableError('stage view produced no stdout');
  }
  // Scan the whole document, not only the fields we consume: a secret anywhere
  // in the response means the read is unsafe to propagate.
  if (containsSecret(text)) {
    throw new StageProbeUnavailableError('stage view response contained a secret-shaped value');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.trim());
  } catch {
    throw new StageProbeUnavailableError('stage view stdout was not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new StageProbeUnavailableError('stage view did not return a single object');
  }
  const source = parsed as Record<string, unknown>;
  const shasum = field(source, 'shasum').toLowerCase();
  if (!SHA1_HEX.test(shasum)) {
    throw new StageProbeUnavailableError('stage view shasum was not a 40-hex SHA-1');
  }
  return Object.freeze({
    stageId: field(source, 'id'),
    packageName: field(source, 'packageName'),
    version: field(source, 'version'),
    shasum,
    status: field(source, 'status')
  });
}

export interface StageProbeOptions {
  readonly runner: NpmProcessRunner;
  readonly env?: Readonly<Record<string, string>>;
}

/**
 * Build a probe bound to a runner. The returned function reads exactly one
 * stage and either returns its sample or throws `StageProbeUnavailableError`.
 */
export function createNpmStageProbe(
  options: StageProbeOptions
): (stageId: string) => StageSample {
  const env = options.env ?? {};
  return (stageId: string): StageSample => {
    if (typeof stageId !== 'string' || stageId.length === 0 || stageId.includes('\n') || containsSecret(stageId)) {
      throw new StageProbeUnavailableError('refusing a malformed or secret-bearing stage id');
    }
    if (Object.values(env).some((value) => containsSecret(value))) {
      throw new StageProbeUnavailableError('refusing secret-bearing environment');
    }
    const result = options.runner(['stage', 'view', stageId, '--json'], env, READ_OPTIONS);
    if ((result.exitCode ?? 1) !== 0) {
      throw new StageProbeUnavailableError(`npm stage view exited ${result.exitCode ?? 'unknown'}`);
    }
    return parseStageViewJson(result.stdout);
  };
}

/**
 * A probe that refuses every call. This is what the public CLI injects today:
 * without a real Registry read the approve path stays blocked before any
 * passkey ceremony instead of approving something it never verified.
 */
export function createRefusingStageProbe(reason: string): (stageId: string) => StageSample {
  return () => {
    throw new StageProbeUnavailableError(reason);
  };
}
