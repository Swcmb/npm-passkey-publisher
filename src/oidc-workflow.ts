// SPDX-License-Identifier: GPL-3.0-or-later
import { EXIT_CODES } from './exit-codes.js';
import { containsSecret, redact } from './redact.js';

/**
 * FR-20 pure GitHub Actions OIDC workflow-template generator and static
 * policy checker. Everything here is PURE and DETERMINISTIC: no network, no
 * child processes, no fs writes, no GitHub Actions run, and no real OIDC
 * publish. The generator emits a least-privilege template labeled
 * `generated-template-only`; the real OIDC publish gate is a MANUAL gate
 * (user-configured npm Trusted Publisher and package) that stays PENDING and
 * is NEVER satisfied by static checks. Reviewed Action SHAs are supplied by
 * the caller — nothing here invents or fetches them.
 */

/** Mock-state label required on every generator output (FR-20). */
export const GENERATED_TEMPLATE_ONLY = 'generated-template-only' as const;

/**
 * The real OIDC publish gate. It is MANUAL and stays PENDING forever in this
 * module: no static check, generation, or test can satisfy it.
 */
export const REAL_OIDC_PUBLISH_GATE = Object.freeze({
  status: 'PENDING' as const,
  mode: 'manual' as const,
  detail:
    'user-configured npm Trusted Publisher and package; static checks never satisfy this gate and no real OIDC publish has run'
});

/** GitHub-hosted runner labels allowed by FR-20. */
const HOSTED_RUNNERS: readonly string[] = Object.freeze([
  'ubuntu-latest',
  'ubuntu-24.04',
  'ubuntu-22.04',
  'windows-latest',
  'macos-latest',
  'macos-14',
  'macos-13'
]);

const NPM_PACKAGE_NAME_PATTERN = /^(@[a-z0-9-*~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const NPM_SCOPE_PATTERN = /^@[a-z0-9][a-z0-9-._]*$/;
const SAFE_BRANCH_PATTERN = /^[A-Za-z0-9._\-/]+$/;
const ACTION_NAME_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const FULL_SHA_PATTERN = /^[0-9a-f]{40}$/;

export interface ReviewedActionSha {
  readonly action: string;
  readonly sha: string;
}

export interface StageTriggerConfig {
  readonly event: 'push' | 'workflow_dispatch';
  /** Required when event is `push`; the branch that triggers the Stage workflow. */
  readonly branch?: string;
}

/**
 * Publish mode is an explicit opt-in. The default and every legacy caller stay
 * `stage-only`; `direct` is a separate, dangerous mode that emits a real
 * `npm publish --provenance` template. The real publish gate remains PENDING
 * and manual in both modes: generating a direct template never publishes.
 */
export type OidcPublishMode = 'stage-only' | 'direct';

export interface OidcWorkflowInput {
  readonly packageName: string;
  readonly trigger: StageTriggerConfig;
  readonly reviewedActions: readonly ReviewedActionSha[];
  /** Optional npm scope, e.g. `@example-scope`; empty or omitted for unscoped. */
  readonly registryScope?: string;
  /** Explicit opt-in; omitted means `stage-only` (never direct by default). */
  readonly publishMode?: OidcPublishMode;
}

export interface GeneratedWorkflowMetadata {
  readonly state: typeof GENERATED_TEMPLATE_ONLY;
  readonly packageName: string;
  readonly registryScope: string;
  readonly trigger: StageTriggerConfig;
  readonly reviewedActions: readonly ReviewedActionSha[];
  readonly runner: string;
  readonly permissions: Readonly<Record<'contents' | 'id-token', string>>;
  readonly oidcMode: 'native-npm-oidc';
  readonly publishCommand: string;
  readonly publishMode: OidcPublishMode;
  readonly persistentWriteToken: false;
  readonly realOidcPublishGate: typeof REAL_OIDC_PUBLISH_GATE;
}

export interface GeneratedOidcWorkflow {
  readonly yaml: string;
  readonly metadata: GeneratedWorkflowMetadata;
}

export type GenerateOidcWorkflowResult =
  | { readonly ok: true; readonly workflow: GeneratedOidcWorkflow }
  | { readonly ok: false; readonly exitCode: number; readonly error: string; readonly field: string };

export interface WorkflowPolicy {
  /** The reviewed full-SHA table every `uses:` ref must match exactly. */
  readonly reviewedActions: readonly ReviewedActionSha[];
  /**
   * The mode the template was generated for. Omitted means `stage-only`, which
   * keeps every legacy caller strict. `direct` is a separate explicit opt-in
   * that permits exactly one direct `npm publish --provenance` step.
   */
  readonly publishMode?: OidcPublishMode;
}

export interface PolicyCheckItem {
  readonly id: string;
  readonly field: string;
  readonly status: 'pass' | 'fail';
}

export type CheckGeneratedWorkflowResult =
  | { readonly ok: true; readonly checks: readonly PolicyCheckItem[] }
  | {
      readonly ok: false;
      readonly exitCode: number;
      readonly error: string;
      readonly field: string;
      readonly checks: readonly PolicyCheckItem[];
    };

interface Rejection {
  readonly exitCode: number;
  readonly error: string;
  readonly field: string;
}

function reject(field: string, exitCode: number, reason: string): Rejection {
  return { exitCode, error: redact(`field=${field}: ${reason}`), field };
}

/** Order matters: shape errors first, then sentinel (policy), then format. */
function checkPlainString(value: unknown, field: string, allowEmpty: boolean): Rejection | undefined {
  if (typeof value !== 'string' || (!allowEmpty && value.length === 0)) {
    return reject(field, EXIT_CODES.usageError, 'must be a non-empty string');
  }
  if (containsSecret(value)) {
    return reject(field, EXIT_CODES.policyBlock, 'contains a secret sentinel [REDACTED]; refusing to embed secrets in a workflow template');
  }
  return undefined;
}

function validatePackageName(value: unknown): Rejection | undefined {
  const shape = checkPlainString(value, 'packageName', false);
  if (shape) return shape;
  if (!NPM_PACKAGE_NAME_PATTERN.test(value as string)) {
    return reject('packageName', EXIT_CODES.usageError, 'is not a lowercase npm package name');
  }
  return undefined;
}

function validateTrigger(trigger: unknown): Rejection | undefined {
  if (trigger === undefined || trigger === null || typeof trigger !== 'object') {
    return reject('trigger', EXIT_CODES.usageError, 'must be a Stage trigger config object');
  }
  const config = trigger as Partial<StageTriggerConfig>;
  if (config.event !== 'push' && config.event !== 'workflow_dispatch') {
    return reject('trigger.event', EXIT_CODES.usageError, "event must be 'push' or 'workflow_dispatch'");
  }
  if (config.event === 'push') {
    const branchShape = checkPlainString(config.branch, 'trigger.branch', false);
    if (branchShape) {
      return branchShape.error.includes('non-empty string')
        ? reject('trigger.branch', EXIT_CODES.usageError, "branch is required when event is 'push'")
        : branchShape;
    }
    const branch = config.branch as string;
    if (containsSecret(branch)) {
      return reject('trigger.branch', EXIT_CODES.policyBlock, 'branch contains a secret sentinel [REDACTED]');
    }
    if (!SAFE_BRANCH_PATTERN.test(branch)) {
      return reject('trigger.branch', EXIT_CODES.usageError, 'branch contains characters outside a safe git branch name');
    }
  }
  return undefined;
}

function validateReviewedActions(actions: unknown): Rejection | undefined {
  if (!Array.isArray(actions) || actions.length === 0) {
    return reject('reviewedActions', EXIT_CODES.usageError, 'must be a non-empty reviewed full-SHA table supplied by the caller');
  }
  for (const [index, entry] of actions.entries()) {
    if (entry === undefined || entry === null || typeof entry !== 'object') {
      return reject('reviewedActions', EXIT_CODES.usageError, `entry[${index}] is malformed`);
    }
    const item = entry as Partial<ReviewedActionSha>;
    for (const key of ['action', 'sha'] as const) {
      if (typeof item[key] !== 'string' || (item[key] as string).length === 0) {
        return reject('reviewedActions', EXIT_CODES.usageError, `entry[${index}].${key} must be a non-empty string`);
      }
      if (containsSecret(item[key] as string)) {
        return reject('reviewedActions', EXIT_CODES.policyBlock, `entry[${index}].${key} contains a secret sentinel [REDACTED]`);
      }
    }
    if (!ACTION_NAME_PATTERN.test(item.action as string)) {
      return reject('reviewedActions', EXIT_CODES.usageError, `entry[${index}].action must be 'owner/repo' without an @ ref or tag`);
    }
    if (!FULL_SHA_PATTERN.test(item.sha as string)) {
      return reject('reviewedActions', EXIT_CODES.usageError, `entry[${index}].sha must be a FULL 40-hex commit SHA`);
    }
  }
  return undefined;
}

function validatePublishMode(value: unknown): Rejection | undefined {
  if (value === undefined) return undefined;
  if (value !== 'stage-only' && value !== 'direct') {
    return reject('publishMode', EXIT_CODES.usageError, "must be 'stage-only' or 'direct'");
  }
  return undefined;
}

function validateRegistryScope(value: unknown): Rejection | undefined {
  if (value === undefined) return undefined;
  const shape = checkPlainString(value, 'registryScope', true);
  if (shape) return shape;
  if ((value as string).length === 0) return undefined;
  if (!NPM_SCOPE_PATTERN.test(value as string)) {
    return reject('registryScope', EXIT_CODES.usageError, 'must be an npm scope like @example-scope');
  }
  return undefined;
}

function buildYaml(packageName: string, trigger: StageTriggerConfig, actions: readonly ReviewedActionSha[], scope: string, publishCommand: string, publishMode: OidcPublishMode): string {
  const lines: string[] = [
    publishMode === 'direct' ? 'name: direct-publish-oidc' : 'name: stage-publish-oidc',
    '# GENERATED TEMPLATE ONLY: this file is generated mock-state. It has never',
    '# run, nothing here has published anything, and no real OIDC publish has',
    '# occurred. The real OIDC publish gate is PENDING and manual: the user',
    '# configures npm Trusted Publisher and the package; static checks never',
    '# satisfy this gate.'
  ];
  if (trigger.event === 'push') {
    lines.push(
      'on:',
      '  push:',
      '    branches:',
      `      - ${trigger.branch as string}`
    );
  } else {
    lines.push('on:', '  workflow_dispatch:');
  }
  lines.push(
    'jobs:',
    '  stage-publish:',
    '    runs-on: ubuntu-latest',
    '    permissions:',
    '      contents: read',
    '      id-token: write',
    '    steps:'
  );
  actions.forEach((entry, index) => {
    lines.push(
      // A plain (unquoted) YAML scalar cannot contain ": " — it would be read
      // as a second key separator and the whole document fails to parse. Use
      // parentheses, and let checkYamlSafety enforce it for any future edit.
      `      - name: Pinned action step ${index + 1} (${entry.action})`,
      `        uses: ${entry.action}@${entry.sha}`
    );
    // setup-node needs the pinned version; without it a hosted run uses the
    // runner default and `npm publish` fails in prepack (`tsc: not found`).
    if (entry.action === 'actions/setup-node') {
      lines.push(
        '        with:',
        "          node-version: '24.22.2'",
        '          cache: npm'
      );
    }
  });
  // npm publish runs the prepack/build script, which needs devDependencies.
  // Install them from the committed lockfile before the publish step.
  lines.push(
    '      - name: Install dependencies',
    '        run: npm ci'
  );
  lines.push(
    publishMode === 'direct'
      ? '      - name: Direct publish via native npm OIDC (user-configured Trusted Publisher required)'
      : '      - name: Stage publish via native npm OIDC',
    `        run: ${publishCommand}`
  );
  if (scope.length > 0) {
    lines.push(`# target registry scope: ${scope}; package: ${packageName}`);
  } else {
    lines.push(`# package: ${packageName}`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Pure, deterministic generator: validated input in, YAML text plus
 * `generated-template-only` metadata out. No network, no fs writes.
 */
export function generateOidcWorkflow(input: OidcWorkflowInput): GenerateOidcWorkflowResult {
  const packageNameRejection = validatePackageName((input as Partial<OidcWorkflowInput> | undefined)?.packageName);
  if (packageNameRejection) return { ok: false, ...packageNameRejection };
  const packageName = (input as OidcWorkflowInput).packageName;

  const triggerRejection = validateTrigger((input as Partial<OidcWorkflowInput> | undefined)?.trigger);
  if (triggerRejection) return { ok: false, ...triggerRejection };
  const trigger = (input as OidcWorkflowInput).trigger;

  const actionsRejection = validateReviewedActions((input as Partial<OidcWorkflowInput> | undefined)?.reviewedActions);
  if (actionsRejection) return { ok: false, ...actionsRejection };
  const reviewedActions = (input as OidcWorkflowInput).reviewedActions.map((entry) => ({
    action: entry.action,
    sha: entry.sha
  }));

  const rawScope = (input as Partial<OidcWorkflowInput> | undefined)?.registryScope;
  const scopeRejection = validateRegistryScope(rawScope);
  if (scopeRejection) return { ok: false, ...scopeRejection };
  const registryScope = typeof rawScope === 'string' ? rawScope : '';

  const rawMode = (input as Partial<OidcWorkflowInput> | undefined)?.publishMode;
  const modeRejection = validatePublishMode(rawMode);
  if (modeRejection) return { ok: false, ...modeRejection };
  const publishMode: OidcPublishMode = rawMode === 'direct' ? 'direct' : 'stage-only';

  const accessFlag = registryScope.length > 0 ? ' --access public' : '';
  const publishCommand = publishMode === 'direct'
    ? `npm publish --provenance${accessFlag}`
    : `npm stage publish --provenance${accessFlag}`;

  const yaml = buildYaml(packageName, trigger, reviewedActions, registryScope, publishCommand, publishMode);

  const metadata: GeneratedWorkflowMetadata = {
    state: GENERATED_TEMPLATE_ONLY,
    packageName,
    registryScope,
    trigger: { event: trigger.event, ...(trigger.event === 'push' ? { branch: trigger.branch as string } : {}) },
    reviewedActions,
    runner: 'ubuntu-latest',
    permissions: { contents: 'read', 'id-token': 'write' },
    oidcMode: 'native-npm-oidc',
    publishCommand,
    publishMode,
    persistentWriteToken: false,
    realOidcPublishGate: REAL_OIDC_PUBLISH_GATE
  };
  return { ok: true, workflow: { yaml, metadata } };
}

// ---------------------------------------------------------------------------
// Static security checker (pure, fail-closed, field-naming).
// ---------------------------------------------------------------------------

function lineMatches(text: string, pattern: RegExp): RegExpMatchArray[] {
  return [...text.matchAll(pattern)];
}

function checkRunner(text: string): PolicyCheckItem | { field: string; detail: string } {
  const matches = lineMatches(text, /^\s*runs-on:\s*(.+)$/gm);
  if (matches.length === 0) {
    return { field: 'runsOn', detail: 'field=runsOn: no runs-on runner label found; a GitHub-hosted runner label is required' };
  }
  for (const match of matches) {
    const value = match[1]?.trim().replace(/^['"]|['"]$/g, '') ?? '';
    if (/self-hosted/i.test(value)) {
      return { field: 'runsOn', detail: `field=runsOn: self-hosted runners are forbidden (got ${value})` };
    }
    if (!HOSTED_RUNNERS.includes(value)) {
      return { field: 'runsOn', detail: `field=runsOn: ${value} is not a known GitHub-hosted runner label` };
    }
  }
  return { id: 'runner', field: 'runsOn', status: 'pass' };
}

function checkStructure(text: string): PolicyCheckItem | { field: string; detail: string } {
  if (lineMatches(text, /^---\s*$/gm).length > 0) {
    return { field: 'yamlText', detail: 'field=yamlText: multi-document YAML is rejected; exactly one workflow document is accepted' };
  }
  if (lineMatches(text, /^[ ]*permissions:/gm).length > 1) {
    return { field: 'permissions', detail: 'field=permissions: multiple permissions blocks are forbidden; exactly one least-privilege block is accepted' };
  }
  return { id: 'structure', field: 'yamlText', status: 'pass' };
}

function checkPermissions(text: string): PolicyCheckItem | { field: string; detail: string } {
  const match = text.match(/^([ ]*)permissions:[ ]*(.*)$/m);
  if (!match) {
    return { field: 'permissions', detail: 'field=permissions: no permissions block found; least privilege requires exactly contents: read and id-token: write' };
  }
  const inlineValue = match[2]?.trim() ?? '';
  if (inlineValue.length > 0) {
    return { field: 'permissions', detail: `field=permissions: inline permission value ${inlineValue} is forbidden (write-all or any blanket grant is never allowed)` };
  }
  const baseIndent = match[1]?.length ?? 0;
  const entries = new Map<string, string>();
  const after = text.slice((match.index ?? 0) + match[0].length);
  for (const line of after.split('\n')) {
    const indentMatch = line.match(/^([ ]*)(.*)$/);
    const indent = indentMatch?.[1]?.length ?? 0;
    const rest = indentMatch?.[2] ?? '';
    if (rest.trim().length === 0) continue;
    if (indent <= baseIndent) break;
    const entry = rest.match(/^([A-Za-z0-9_-]+):\s*(.+?)\s*$/);
    if (!entry) {
      // PARSE-STRICT (fail-closed): an unparseable non-empty deeper-indented
      // line inside the block (comment, sequence item, anything) rejects the
      // whole template — silently skipping it would let content after it
      // (e.g. an extra scope) escape the exact-set check.
      return { field: 'permissions', detail: `field=permissions: unparseable content inside the permissions block is rejected (${rest.trim()}); the block must contain exactly scope: value entries` };
    }
    entries.set(entry[1] as string, entry[2] as string);
  }
  const expected: Readonly<Record<string, string>> = { contents: 'read', 'id-token': 'write' };
  for (const [key, value] of entries) {
    const wanted = expected[key];
    if (wanted === undefined) {
      return { field: 'permissions', detail: `field=permissions: extra permission scope ${key}: ${value} is forbidden` };
    }
    if (value !== wanted) {
      return { field: 'permissions', detail: `field=permissions: ${key}: ${value} must be ${key}: ${wanted}` };
    }
  }
  for (const key of Object.keys(expected)) {
    if (!entries.has(key)) {
      return { field: 'permissions', detail: `field=permissions: missing required ${key}: ${expected[key]}` };
    }
  }
  return { id: 'permissions', field: 'permissions', status: 'pass' };
}

function checkActions(text: string, policy: WorkflowPolicy): PolicyCheckItem | { field: string; detail: string } {
  const reviewed = new Map(policy.reviewedActions.map((entry) => [`${entry.action}@${entry.sha}`, entry]));
  const uses = lineMatches(text, /^\s*uses:\s*(\S+)\s*$/gm);
  for (const match of uses) {
    const ref = match[1] ?? '';
    const atIndex = ref.lastIndexOf('@');
    if (atIndex <= 0 || atIndex === ref.length - 1) {
      return { field: 'actions', detail: `field=actions: uses ref ${ref} is malformed; every Action must be owner/repo@FULL-SHA` };
    }
    const action = ref.slice(0, atIndex);
    const sha = ref.slice(atIndex + 1);
    if (!ACTION_NAME_PATTERN.test(action)) {
      return { field: 'actions', detail: `field=actions: uses ref ${ref} is not an owner/repo Action name` };
    }
    if (!FULL_SHA_PATTERN.test(sha)) {
      return { field: 'actions', detail: `field=actions: uses ref ${ref} is not pinned to a FULL 40-hex commit SHA (tags and branches are forbidden)` };
    }
    if (!reviewed.has(`${action}@${sha}`)) {
      return { field: 'actions', detail: `field=actions: uses ref ${ref} is not in the caller-reviewed full-SHA table` };
    }
  }
  return { id: 'actions', field: 'actions', status: 'pass' };
}

function checkSecrets(text: string): PolicyCheckItem | { field: string; detail: string } {
  if (/\bNPM_TOKEN\b/.test(text)) {
    return { field: 'secrets', detail: 'field=secrets: NPM_TOKEN secret reference is forbidden; OIDC comes from id-token: write only' };
  }
  if (/\bNODE_AUTH_TOKEN\b/.test(text)) {
    return { field: 'secrets', detail: 'field=secrets: NODE_AUTH_TOKEN secret reference is forbidden; OIDC comes from id-token: write only' };
  }
  if (/\$\{\{\s*secrets\./.test(text)) {
    return { field: 'secrets', detail: 'field=secrets: secrets context expressions are forbidden in this template' };
  }
  return { id: 'secrets', field: 'secrets', status: 'pass' };
}

function checkPublishStep(text: string, publishMode: OidcPublishMode): PolicyCheckItem | { field: string; detail: string } {
  const direct = lineMatches(text, /\bnpm\s+publish\b/g);
  const staged = lineMatches(text, /\bnpm\s+stage\s+publish\b/g);

  if (publishMode === 'direct') {
    // Direct mode permits exactly ONE direct publish and NO stage publish.
    // Every other gate (permissions/secrets/token/runner/actions/yamlSafety)
    // is unchanged and remains fail-closed.
    if (direct.length !== 1) {
      return { field: 'publishStep', detail: 'field=publishStep: direct mode requires exactly one npm publish --provenance step' };
    }
    if (staged.length > 0) {
      return { field: 'publishStep', detail: 'field=publishStep: direct mode must not combine a stage publish with a direct publish' };
    }
    const command = text.match(/\bnpm\s+publish\b([^\n]*)/);
    if (!(command?.[1] ?? '').includes('--provenance')) {
      return { field: 'publishStep', detail: 'field=publishStep: npm publish without --provenance is forbidden; native npm OIDC requires provenance' };
    }
    return { id: 'publishStep', field: 'publishStep', status: 'pass' };
  }

  // Stage-only templates (the default and every legacy caller) must never carry
  // a direct publish, even alongside a valid Stage step.
  if (direct.length > 0) {
    return { field: 'publishStep', detail: 'field=publishStep: direct npm publish is forbidden in a stage-only template; use npm stage publish --provenance' };
  }
  if (staged.length === 0) {
    return { field: 'publishStep', detail: 'field=publishStep: no npm stage publish step found; the Stage publish step via native npm OIDC is required' };
  }
  for (const match of lineMatches(text, /\bnpm\s+stage\s+publish\b([^\n]*)/g)) {
    if (!(match[1] ?? '').includes('--provenance')) {
      return { field: 'publishStep', detail: 'field=publishStep: npm stage publish without --provenance is forbidden; native npm OIDC requires provenance' };
    }
  }
  return { id: 'publishStep', field: 'publishStep', status: 'pass' };
}

function checkPersistentToken(text: string): PolicyCheckItem | { field: string; detail: string } {
  if (/npm\s+token\s+(create|revoke|list)/i.test(text)) {
    return { field: 'persistentToken', detail: 'field=persistentToken: npm token operations are forbidden; the tool MUST NOT create or store a persistent npm write token' };
  }
  if (/\bcreate[a-z ]*write.?token\b/i.test(text)) {
    return { field: 'persistentToken', detail: 'field=persistentToken: creating or storing a persistent write token is forbidden' };
  }
  return { id: 'persistentToken', field: 'persistentToken', status: 'pass' };
}

const BLOCK_SCALAR_INDICATORS = /^[|>][-+0-9]*$/;

interface PendingScalar {
  /** Indent of the key line that opened the scalar. */
  readonly keyIndent: number;
  /** 'block' consumes every deeper line verbatim; 'quoted' ends at a closer. */
  readonly kind: 'block' | 'quoted';
  /** True once a quoted scalar's opening quote has been closed. */
  closed: boolean;
}

/**
 * Reject YAML that GitHub cannot parse. The generator used to emit
 * `name: Pinned action step 1: actions/checkout`, whose second ": " turned the
 * scalar into a nested mapping: GitHub answered with "This run likely failed
 * because of a workflow file issue", zero jobs, and no `workflow_dispatch`, so
 * every static check above still passed while the file was unusable.
 *
 * Scope is deliberately shallow: this reads the indentation-sensitive shape of
 * the workflow the generator emits, not general YAML. A block scalar (`run: |`)
 * is consumed as free-form body, a multi-line quoted scalar is tracked until
 * its closer, and everything else must be a `key: value` pair, a sequence item,
 * or a comment.
 */
function checkYamlSafety(text: string): PolicyCheckItem | { field: string; detail: string } {
  let pending: PendingScalar | undefined;
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim().length === 0) continue;
    const indent = line.length - line.trimStart().length;

    if (pending !== undefined) {
      if (pending.kind === 'block') {
        // A block scalar owns every deeper line. A line indented at or less
        // than its key ends it and falls through to normal shape checking.
        if (indent > pending.keyIndent) continue;
        pending = undefined;
      } else {
        if (!pending.closed && line.trimEnd().endsWith("'")) pending.closed = true;
        if (pending.closed && indent <= pending.keyIndent) pending = undefined;
        else continue;
      }
    }

    if (line.trimStart().startsWith('#')) continue;

    const pair = line.match(/^\s*(?:-[ ]+)?([A-Za-z_][A-Za-z0-9_.-]*):(?:[ ]+(.*))?$/);
    const item = line.match(/^\s*-[ ]+(.*)$/);
    if (pair === null && item === null) {
      return {
        field: 'yamlText',
        detail: `field=yamlText: line ${index + 1} is neither a "key: value" pair, a sequence item, nor a comment; YAML could not read it inside the emitted structure (${line.trim()})`
      };
    }

    const raw = pair === null ? (item?.[1] ?? '') : (pair[2] ?? '');
    const value = raw.trim();
    if (value.length === 0) continue;
    if (BLOCK_SCALAR_INDICATORS.test(value)) {
      pending = { keyIndent: indent, kind: 'block', closed: true };
      continue;
    }
    if (/^'/.test(value)) {
      // A single-line scalar closes on its own final quote. A multi-line one
      // stays pending until a later line supplies the closer.
      const closed = value.length > 1 && value.endsWith("'");
      if (closed) continue;
      pending = { keyIndent: indent, kind: 'quoted', closed: false };
      continue;
    }
    if (/^"/.test(value)) continue;
    // A plain scalar may not carry flow-mapping / flow-sequence punctuation:
    // YAML reads `a {b}` or `a [b]` as a flow collection start, so the value
    // silently becomes something other than the string the caller wrote.
    if (/[{}[\]]/.test(value)) {
      return {
        field: 'yamlText',
        detail: `field=yamlText: line ${index + 1} has flow collection punctuation ({} or []) inside an unquoted plain scalar, which YAML would read as structure (${line.trim()})`
      };
    }
    if (value.includes(': ')) {
      return {
        field: 'yamlText',
        detail: `field=yamlText: line ${index + 1} has an unquoted value containing ": ", which YAML reads as a nested mapping and the workflow fails to parse (${line.trim()})`
      };
    }
    if (/(^|[ ])#/.test(value)) {
      return {
        field: 'yamlText',
        detail: `field=yamlText: line ${index + 1} has an unquoted value containing " #", which YAML reads as a comment (${line.trim()})`
      };
    }
  }
  if (pending !== undefined && pending.kind === 'quoted' && !pending.closed) {
    return { field: 'yamlText', detail: 'field=yamlText: a quoted scalar is never closed; the document cannot be parsed' };
  }
  return { id: 'yamlSafety', field: 'yamlText', status: 'pass' };
}

/**
 * Pure, fail-closed static security checker for a generated workflow YAML.
 * Returns per-item pass/fail with field-naming errors; any malformed input,
 * sentinel content, or policy violation rejects the whole template.
 */
export function checkGeneratedWorkflow(
  yamlText: unknown,
  policy: WorkflowPolicy
): CheckGeneratedWorkflowResult {
  if (typeof yamlText !== 'string' || yamlText.trim().length === 0) {
    return {
      ok: false,
      exitCode: EXIT_CODES.usageError,
      error: redact('field=yamlText: must be a non-empty workflow YAML string'),
      field: 'yamlText',
      checks: []
    };
  }
  const tableRejection = validateReviewedActions(policy?.reviewedActions);
  if (tableRejection) {
    return {
      ok: false,
      exitCode: tableRejection.exitCode,
      error: tableRejection.error,
      field: tableRejection.field,
      checks: []
    };
  }
  const modeRejection = validatePublishMode(policy?.publishMode);
  if (modeRejection) {
    return { ok: false, exitCode: modeRejection.exitCode, error: modeRejection.error, field: modeRejection.field, checks: [] };
  }
  const publishMode: OidcPublishMode = policy?.publishMode === 'direct' ? 'direct' : 'stage-only';
  if (containsSecret(yamlText)) {
    return {
      ok: false,
      exitCode: EXIT_CODES.policyBlock,
      error: redact(`field=yamlText: contains a secret sentinel [REDACTED]; workflow templates must never embed secrets`),
      field: 'yamlText',
      checks: [{ id: 'sentinel', field: 'yamlText', status: 'fail' }]
    };
  }

  const checks: PolicyCheckItem[] = [];
  const runCheck = (result: PolicyCheckItem | { field: string; detail: string }): CheckGeneratedWorkflowResult => {
    if ('status' in result) {
      checks.push(result);
      return { ok: true, checks };
    }
    checks.push({ id: result.field, field: result.field, status: 'fail' });
    return {
      ok: false,
      exitCode: EXIT_CODES.policyBlock,
      error: redact(result.detail),
      field: result.field,
      checks
    };
  };

  const sentinelCheck: PolicyCheckItem = { id: 'sentinel', field: 'yamlText', status: 'pass' };
  const structure = runCheck(checkStructure(yamlText));
  if (!structure.ok) return structure;
  const runner = runCheck(checkRunner(yamlText));
  if (!runner.ok) return runner;
  const permissions = runCheck(checkPermissions(yamlText));
  if (!permissions.ok) return permissions;
  const actions = runCheck(checkActions(yamlText, policy));
  if (!actions.ok) return actions;
  const secrets = runCheck(checkSecrets(yamlText));
  if (!secrets.ok) return secrets;
  const publishStep = runCheck(checkPublishStep(yamlText, publishMode));
  if (!publishStep.ok) return publishStep;
  const persistentToken = runCheck(checkPersistentToken(yamlText));
  if (!persistentToken.ok) return persistentToken;
  const yamlSafety = runCheck(checkYamlSafety(yamlText));
  if (!yamlSafety.ok) return yamlSafety;
  const sentinel = runCheck(sentinelCheck);
  if (!sentinel.ok) return sentinel;
  return { ok: true, checks };
}
