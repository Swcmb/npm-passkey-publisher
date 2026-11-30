// SPDX-License-Identifier: GPL-3.0-or-later
import { execFileSync } from 'node:child_process';
import type { Config } from './config.js';
import { EXIT_CODES } from './exit-codes.js';
import { redact } from './redact.js';

export const DOCTOR_STATES = [
  'READY',
  'NEEDS_USER_ACTION',
  'NOT_CONFIGURED',
  'AUTH_EXPIRED',
  'UNSUPPORTED',
  'BLOCKED_BY_POLICY'
] as const;

export type DoctorState = typeof DOCTOR_STATES[number];

export const DOCTOR_COMPONENT_NAMES = [
  'node',
  'npm',
  'registry',
  'npmLogin',
  'npmWhoami',
  'keepassCli',
  'keepassGui',
  'keepassDatabase',
  'browser',
  'git',
  'passkeyMetadata',
  'credentialChallenge'
] as const;

export type DoctorComponentName = typeof DOCTOR_COMPONENT_NAMES[number];

export type CompatibilityStatus = 'verified' | 'candidate' | 'unverified';

export interface CompatibilityEvidenceRow {
  component: string;
  version: string;
  evidenceSource: string;
  testRecord: string;
  status: CompatibilityStatus;
}

/** Provenance of a doctor measurement. Never a real-service claim by itself. */
export type ProbeEvidenceStatus = 'observed' | 'candidate' | 'unavailable';

export interface DoctorEvidence {
  /** Fixed command-style label; never a raw path or user-controlled string. */
  source: string;
  /** ISO 8601 from the injected clock, or the literal 'unavailable'. */
  observedAt: string;
  status: ProbeEvidenceStatus;
}

export interface DoctorProbeResult {
  state: DoctorState;
  detail: string;
  nextStep?: string;
  /** Retained for status-edge.ts compatibility. */
  evidence?: string;
  evidenceDetail?: DoctorEvidence;
  probeFailed?: boolean;
}

export interface DoctorProbeInputs {
  node: DoctorProbeResult;
  npm: DoctorProbeResult;
  registry: DoctorProbeResult;
  npmLogin: DoctorProbeResult;
  npmWhoami: DoctorProbeResult;
  keepassCli: DoctorProbeResult;
  keepassGui: DoctorProbeResult;
  keepassDatabase: DoctorProbeResult;
  browser: DoctorProbeResult;
  git: DoctorProbeResult;
  passkeyMetadata: DoctorProbeResult;
  credentialChallenge: DoctorProbeResult;
  compatibilityRegistry?: readonly CompatibilityEvidenceRow[];
  /** Non-component configuration channels; absent means offline, no network probe. */
  probeMode?: 'offline' | 'local';
  networkProbe?: boolean;
}

export interface DoctorComponentState extends DoctorProbeResult {
  name: DoctorComponentName;
}

export interface DoctorSnapshot {
  overallState: DoctorState;
  components: readonly DoctorComponentState[];
  compatibility: {
    registry: readonly CompatibilityEvidenceRow[];
    claimPolicy: string;
  };
  manualWindowsGate: string;
  networkPolicy: string;
}

export interface RouteResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

type CompatibilityValidation =
  | { ok: true; rows: readonly CompatibilityEvidenceRow[] }
  | { ok: false; error: string };

const COMPONENT_SET: ReadonlySet<string> = new Set(DOCTOR_COMPONENT_NAMES);
const STATE_SET: ReadonlySet<string> = new Set(DOCTOR_STATES);

export const EMPTY_COMPATIBILITY_REGISTRY: readonly CompatibilityEvidenceRow[] = Object.freeze([]);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCompatibilityStatus(value: unknown): value is CompatibilityStatus {
  return value === 'verified' || value === 'candidate' || value === 'unverified';
}

export function validateCompatibilityRegistry(value: unknown): CompatibilityValidation {
  if (!Array.isArray(value)) {
    return { ok: false, error: redact('compatibility registry must be an array') };
  }

  const rows: CompatibilityEvidenceRow[] = [];
  for (const [index, entry] of value.entries()) {
    if (!isObject(entry)) {
      return { ok: false, error: redact(`compatibility registry row ${index} must be an object`) };
    }
    const rawComponent = entry.component;
    const rawVersion = entry.version;
    const rawEvidenceSource = entry.evidenceSource;
    const rawTestRecord = entry.testRecord;
    const rawStatus = entry.status;
    for (const [field, value] of [
      ['component', rawComponent],
      ['version', rawVersion],
      ['evidenceSource', rawEvidenceSource],
      ['testRecord', rawTestRecord],
      ['status', rawStatus]
    ] as const) {
      if (typeof value !== 'string') {
        return { ok: false, error: redact(`compatibility registry row ${index} field=${field} must be a string`) };
      }
    }
    const component = rawComponent as string;
    const version = rawVersion as string;
    const evidenceSource = rawEvidenceSource as string;
    const testRecord = rawTestRecord as string;
    const status = rawStatus as string;
    if (!component.trim() || !version.trim()) {
      return { ok: false, error: redact(`compatibility registry row ${index} requires component and version`) };
    }
    if (!isCompatibilityStatus(status)) {
      return { ok: false, error: redact(`compatibility registry row ${index} has an invalid status`) };
    }
    if (status === 'verified' && (!evidenceSource.trim() || !testRecord.trim())) {
      return {
        ok: false,
        error: redact(`compatibility registry row ${index} status=verified requires evidenceSource and testRecord`)
      };
    }
    rows.push({
      component,
      version,
      evidenceSource,
      testRecord,
      status
    });
  }
  return { ok: true, rows: Object.freeze(rows) };
}

export function writeCompatibilityRegistry(rows: readonly CompatibilityEvidenceRow[]): string {
  const validation = validateCompatibilityRegistry(rows);
  if (!validation.ok) throw new Error(validation.error);
  return `${JSON.stringify(validation.rows, null, 2)}\n`;
}

const NETWORK_POLICY_OFFLINE = 'timeout=not-applicable; remote-state=unknown; network probes disabled in offline/local mode';
const NETWORK_POLICY_OFFLINE_BLOCKED = 'timeout=not-applicable; remote-state=unknown; network probes disabled (policy block: network-probe-not-implemented)';
const NETWORK_POLICY_LOCAL = 'timeout=5000ms; remote-state=unknown; network probes disabled';
const NETWORK_POLICY_LOCAL_BLOCKED = 'timeout=5000ms; remote-state=unknown; network probes disabled (policy block: network-probe-not-implemented)';

function deriveNetworkPolicy(inputs: DoctorProbeInputs): string {
  const local = inputs.probeMode === 'local';
  const network = inputs.networkProbe === true;
  if (local) return network ? NETWORK_POLICY_LOCAL_BLOCKED : NETWORK_POLICY_LOCAL;
  return network ? NETWORK_POLICY_OFFLINE_BLOCKED : NETWORK_POLICY_OFFLINE;
}

function isIsoTimestamp(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value)) return false;
  return !Number.isNaN(Date.parse(value));
}

function isProbeEvidenceStatus(value: unknown): value is ProbeEvidenceStatus {
  return value === 'observed' || value === 'candidate' || value === 'unavailable';
}

function sanitizeEvidence(evidence: DoctorEvidence | undefined): DoctorEvidence | undefined {
  if (evidence === undefined) return undefined;
  const source = redact(typeof evidence.source === 'string' ? evidence.source : '');
  if (!isIsoTimestamp(evidence.observedAt) || !isProbeEvidenceStatus(evidence.status)) {
    return { source, observedAt: 'unavailable', status: 'unavailable' };
  }
  return { source, observedAt: evidence.observedAt, status: evidence.status };
}

function sanitizeProbeResult(name: DoctorComponentName, result: DoctorProbeResult): DoctorComponentState {
  return {
    name,
    state: result.state,
    detail: redact(result.detail),
    evidence: result.evidence === undefined ? undefined : redact(result.evidence),
    evidenceDetail: sanitizeEvidence(result.evidenceDetail),
    nextStep: result.nextStep === undefined ? undefined : redact(result.nextStep),
    probeFailed: result.probeFailed === true
  };
}

function effectiveComponentStates(inputs: DoctorProbeInputs): readonly DoctorComponentState[] {
  const components = DOCTOR_COMPONENT_NAMES.filter((name) => COMPONENT_SET.has(name)).map((name) => (
    sanitizeProbeResult(name, inputs[name])
  ));

  const metadata = components.find((component) => component.name === 'passkeyMetadata');
  const challenge = components.find((component) => component.name === 'credentialChallenge');
  if (metadata && metadata.state === 'READY' && challenge?.state !== 'READY') {
    return components.map((component) => (
      component.name === 'passkeyMetadata'
        ? {
          ...component,
          state: 'NEEDS_USER_ACTION' as DoctorState,
          detail: 'candidate only; KPEX_PASSKEY metadata is not proof of a real challenge',
          evidence: redact(component.evidence ?? 'metadata candidate'),
          nextStep: 'run an authorized real npm WebAuthn challenge before claiming credential readiness'
        }
        : component
    ));
  }
  return components;
}

function aggregateState(components: readonly DoctorComponentState[]): DoctorState {
  const states = new Set(components.map((component) => component.state));
  if (states.has('BLOCKED_BY_POLICY')) return 'BLOCKED_BY_POLICY';
  if (states.has('UNSUPPORTED')) return 'UNSUPPORTED';
  if (states.has('AUTH_EXPIRED')) return 'AUTH_EXPIRED';
  if (states.has('NOT_CONFIGURED')) return 'NOT_CONFIGURED';
  if (states.has('NEEDS_USER_ACTION')) return 'NEEDS_USER_ACTION';
  if (components.length > 0 && components.every((component) => component.state === 'READY')) return 'READY';
  return 'NEEDS_USER_ACTION';
}

/**
 * OPT-IN boundary: bounded local process probes overlaid on the offline inputs.
 * Missing probeMode means offline and spawns nothing. Probes are version checks
 * only: no shell, no network call, no credential read, 5s timeout per command.
 */
export function createRealDoctorInputs(config: Config): Partial<DoctorProbeInputs> {
  if (config.probeMode !== 'local') return {};
  const observedAt = new Date().toISOString();
  const observe = (
    component: DoctorComponentName,
    command: string,
    args: readonly string[]
  ): DoctorProbeResult => {
    const source = `${command} ${args.join(' ')}`.trim();
    try {
      const out = execFileSync(command, [...args], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true
      });
      return {
        state: 'READY',
        detail: `path=${command}; version=${out.trim()}`,
        nextStep: 'none',
        evidence: `source=${source}; observedAt=${observedAt}`
      };
    } catch {
      return {
        state: 'NOT_CONFIGURED',
        detail: `probe failed for ${component}`,
        nextStep: `install or configure ${component}`,
        evidence: `source=${source}; observedAt=${observedAt}`,
        probeFailed: true
      };
    }
  };
  return {
    node: observe('node', process.execPath, ['--version']),
    npm: process.platform === 'win32'
      ? observe('npm', process.env.ComSpec ?? 'cmd.exe', ['/c', 'npm --version'])
      : observe('npm', 'npm', ['--version']),
    keepassCli: observe('keepassCli', 'keepassxc-cli', ['--version']),
    browser: observe('browser', 'chrome', ['--version']),
    git: observe('git', 'git', ['--version'])
  };
}

export function collectDoctorSnapshot(inputs: DoctorProbeInputs): DoctorSnapshot {
  for (const name of DOCTOR_COMPONENT_NAMES) {
    const result = inputs[name];
    if (!result || !STATE_SET.has(result.state)) {
      throw new Error(redact(`doctor probe ${name} has an invalid state`));
    }
  }

  const registryInput = inputs.compatibilityRegistry ?? EMPTY_COMPATIBILITY_REGISTRY;
  const registryValidation = validateCompatibilityRegistry(registryInput);
  if (!registryValidation.ok) throw new Error(registryValidation.error);

  const registry = registryValidation.rows.map((row) => ({
    component: redact(row.component),
    version: redact(row.version),
    evidenceSource: redact(row.evidenceSource),
    testRecord: redact(row.testRecord),
    status: row.status
  }));
  const components = effectiveComponentStates(inputs);

  return {
    overallState: aggregateState(components),
    components,
    compatibility: {
      registry,
      claimPolicy: 'A version is verified only with evidenceSource and an actual testRecord; no untested version is claimed supported.'
    },
    manualWindowsGate: 'PENDING',
    networkPolicy: deriveNetworkPolicy(inputs)
  };
}

export function doctorExitCode(snapshot: DoctorSnapshot): number {
  // Precedence is intentional: a probe that actually ran and failed is an
  // operational failure (1) even when a policy block is also present. An
  // offline BLOCKED_BY_POLICY with no failed probe maps to policy block (3).
  if (snapshot.components.some((component) => component.probeFailed === true)) {
    return EXIT_CODES.operationalFailure;
  }
  if (snapshot.overallState === 'BLOCKED_BY_POLICY') return EXIT_CODES.policyBlock;
  if (snapshot.overallState === 'READY') return EXIT_CODES.success;
  return EXIT_CODES.userActionRequired;
}

export function renderDoctorSnapshot(snapshot: DoctorSnapshot): string {
  const lines = [
    `doctor: overall ${snapshot.overallState}`,
    `manual-windows-gate: ${redact(snapshot.manualWindowsGate)}`,
    `network-policy: ${redact(snapshot.networkPolicy)}`,
    `compatibility=${snapshot.compatibility.registry.length} evidence rows; no version claimed supported without evidenceSource and testRecord`,
    `compatibility-policy: ${redact(snapshot.compatibility.claimPolicy)}`
  ];

  const probed = snapshot.components.filter((component) => component.evidenceDetail !== undefined);
  if (probed.length > 0) {
    lines.push('probes:');
    for (const component of probed) {
      const evidence = component.evidenceDetail as DoctorEvidence;
      lines.push(
        `component=${redact(component.name)} state=${component.state} `
        + `source=${redact(evidence.source)} observedAt=${evidence.observedAt} status=${evidence.status}`
      );
    }
  }

  for (const component of snapshot.components) {
    lines.push(
      `component=${redact(component.name)} state=${component.state} `
      + `detail=${redact(component.detail)} evidence=${redact(component.evidence ?? 'none')} `
      + `next=${redact(component.nextStep ?? 'none')} probe=${component.probeFailed === true ? 'failed' : 'ok'}`
    );
  }

  return `${lines.join('\n')}\n`;
}

export function runDoctor(inputs: DoctorProbeInputs): RouteResult {
  const snapshot = collectDoctorSnapshot(inputs);
  return {
    exitCode: doctorExitCode(snapshot),
    stdout: renderDoctorSnapshot(snapshot),
    stderr: ''
  };
}
