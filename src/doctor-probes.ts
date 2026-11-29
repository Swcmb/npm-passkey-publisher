// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Opt-in Doctor real environment probes.
 *
 * This is the ONLY production module allowed to run bounded local version
 * commands. It is reached through an injected dependency from the composition
 * root (src/doctor-edge.ts); the default CLI path stays hermetic. Any real
 * probe result is local-host evidence only — it is never a real-service claim.
 */
import childProcess from 'node:child_process';
import { existsSync } from 'node:fs';
import type {
  DoctorProbeInputs,
  DoctorProbeResult,
  ProbeEvidenceStatus
} from './doctor.js';
import { NPM_CHILD_ENV_ALLOWLIST } from './npm-exec.js';
import { containsSecret, redact } from './redact.js';

const PROBE_TIMEOUT_MS = 5000;
const FAILURE_REASON = 'version probe failed or timed out; raw output discarded';
const ABSENT_KEEPASS_REASON = 'KEEPASSXC_CLI_PATH is not configured';
const ABSENT_BROWSER_REASON = 'no-system-browser; no Edge or Chrome executable found';
const BLOCKED_REASON = 'network-probe-not-implemented; no registry identity request sent';
const BLOCKED_SOURCE = 'registry-identity-policy';
const MANUAL_NEXT_STEP = 'verify the component manually on the Windows gate';

export interface DoctorProbeDeps {
  readonly exec?: (command: string, args: readonly string[], timeoutMs: number) => string;
  readonly exists?: (candidatePath: string) => boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => Date;
  readonly platform?: NodeJS.Platform;
  /** Defaults to process.execPath; injectable so tests run zero real processes. */
  readonly nodePath?: string;
  /** Defaults to env['npm_execpath'] when absolute, otherwise 'npm'. */
  readonly npmPath?: string;
}

interface BrowserCandidate {
  readonly path: string;
  readonly label: 'msedge' | 'chrome';
}

function buildChildEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = {};
  for (const name of NPM_CHILD_ENV_ALLOWLIST) {
    const value = env[name];
    if (value === undefined || containsSecret(name) || containsSecret(value)) continue;
    childEnv[name] = value;
  }
  return childEnv;
}

function defaultExec(
  command: string,
  args: readonly string[],
  timeoutMs: number,
  env: NodeJS.ProcessEnv
): string {
  return childProcess.execFileSync(command, [...args], {
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    env: buildChildEnv(env)
  });
}

function extractVersion(output: string): string | undefined {
  const firstLine = output.split(/\r?\n/, 1)[0]?.trim() ?? '';
  return firstLine.length > 0 ? firstLine.slice(0, 120) : undefined;
}

function versionOrUndefined(
  exec: (command: string, args: readonly string[], timeoutMs: number) => string,
  command: string,
  args: readonly string[]
): string | undefined {
  try {
    return extractVersion(exec(command, args, PROBE_TIMEOUT_MS));
  } catch {
    return undefined;
  }
}

function readyResult(
  detail: string,
  source: string,
  observedAt: string,
  status: ProbeEvidenceStatus
): DoctorProbeResult {
  return {
    state: 'READY',
    detail: redact(detail),
    nextStep: 'none',
    evidence: source,
    evidenceDetail: { source, observedAt, status }
  };
}

function unavailableResult(
  probeFailed: boolean,
  source: string,
  observedAt: string,
  reason: string = FAILURE_REASON
): DoctorProbeResult {
  return {
    state: 'NOT_CONFIGURED',
    detail: redact(reason),
    nextStep: MANUAL_NEXT_STEP,
    evidence: 'none',
    evidenceDetail: { source, observedAt, status: 'unavailable' },
    probeFailed
  };
}

function isAbsoluteLike(value: string, platform: NodeJS.Platform): boolean {
  if (platform === 'win32') return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\');
  return value.startsWith('/');
}

function resolveNpmPath(
  deps: DoctorProbeDeps,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): string {
  if (deps.npmPath !== undefined && deps.npmPath.length > 0) return deps.npmPath;
  const fromEnv = env.npm_execpath;
  if (typeof fromEnv === 'string' && fromEnv.length > 0 && isAbsoluteLike(fromEnv, platform)) {
    return fromEnv;
  }
  return 'npm';
}

function joinForPlatform(dir: string, name: string, platform: NodeJS.Platform): string {
  const sep = platform === 'win32' ? '\\' : '/';
  const normalize = (value: string): string => value.replace(/[\\/]/g, sep);
  return `${normalize(dir)}${sep}${normalize(name)}`;
}

function browserCandidates(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv
): readonly BrowserCandidate[] {
  const pathSep = platform === 'win32' ? ';' : ':';
  const pathDirs = (env.PATH ?? '').split(pathSep).filter(Boolean);
  if (platform === 'win32') {
    const roots = [
      env.PROGRAMFILES,
      env['PROGRAMFILES(X86)'],
      env.LOCALAPPDATA
    ].filter((value): value is string => typeof value === 'string' && value.length > 0);
    const dirs = [...roots, ...pathDirs];
    return [
      ...dirs.map((dir) => ({ path: joinForPlatform(dir, 'msedge.exe', platform), label: 'msedge' as const })),
      ...dirs.map((dir) => ({ path: joinForPlatform(dir, 'Microsoft/Edge/Application/msedge.exe', platform), label: 'msedge' as const })),
      ...dirs.map((dir) => ({ path: joinForPlatform(dir, 'chrome.exe', platform), label: 'chrome' as const })),
      ...dirs.map((dir) => ({ path: joinForPlatform(dir, 'Google/Chrome/Application/chrome.exe', platform), label: 'chrome' as const }))
    ];
  }
  if (platform === 'darwin') {
    const dirs = ['/Applications', '/usr/bin', '/usr/local/bin', ...pathDirs];
    return [
      ...dirs.map((dir) => ({ path: joinForPlatform(dir, 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge', platform), label: 'msedge' as const })),
      ...dirs.map((dir) => ({ path: joinForPlatform(dir, 'Google Chrome.app/Contents/MacOS/Google Chrome', platform), label: 'chrome' as const }))
    ];
  }
  const dirs = ['/usr/bin', '/usr/local/bin', '/opt', ...pathDirs];
  return [
    ...dirs.map((dir) => ({ path: joinForPlatform(dir, 'microsoft-edge', platform), label: 'msedge' as const })),
    ...dirs.map((dir) => ({ path: joinForPlatform(dir, 'microsoft-edge-stable', platform), label: 'msedge' as const })),
    ...dirs.map((dir) => ({ path: joinForPlatform(dir, 'google-chrome', platform), label: 'chrome' as const })),
    ...dirs.map((dir) => ({ path: joinForPlatform(dir, 'google-chrome-stable', platform), label: 'chrome' as const }))
  ];
}

/**
 * Returns only the components that a real probe can speak for. The caller
 * overlays this partial result on the offline inputs. Zero children are spawned
 * and the clock is never read unless a switch is explicitly enabled.
 */
export function createDoctorRealProbes(deps: DoctorProbeDeps = {}): Partial<DoctorProbeInputs> {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const isLocal = env.NPM_PASSKEY_DOCTOR_PROBE_MODE === 'local';
  const networkProbe = env.NPM_PASSKEY_DOCTOR_NETWORK_PROBE === '1';
  if (!isLocal && !networkProbe) return {};

  const now = deps.now ?? (() => new Date());
  const observedAt = now().toISOString();
  const result: Partial<DoctorProbeInputs> = {};

  if (networkProbe) {
    result.npmWhoami = {
      state: 'BLOCKED_BY_POLICY',
      detail: BLOCKED_REASON,
      nextStep: 'no network probe is implemented; do not claim real registry identity',
      evidence: BLOCKED_SOURCE,
      evidenceDetail: { source: BLOCKED_SOURCE, observedAt, status: 'unavailable' }
    };
  }
  if (!isLocal) return result;

  const exec = deps.exec ?? ((command: string, args: readonly string[], timeoutMs: number) => (
    defaultExec(command, args, timeoutMs, env)
  ));
  const exists = deps.exists ?? existsSync;
  const nodePath = deps.nodePath ?? process.execPath;

  const nodeVersion = versionOrUndefined(exec, nodePath, ['--version']);
  result.node = nodeVersion
    ? readyResult(`path=${nodePath}; version=${nodeVersion}`, 'node --version', observedAt, 'observed')
    : unavailableResult(true, 'node --version', observedAt);

  const npmPath = resolveNpmPath(deps, env, platform);
  const npmCommand = platform === 'win32' ? (env.COMSPEC ?? 'cmd.exe') : 'npm';
  const npmArgs: readonly string[] = platform === 'win32' ? ['/c', 'npm --version'] : ['--version'];
  const npmVersion = versionOrUndefined(exec, npmCommand, npmArgs);
  if (npmVersion === undefined) {
    result.npm = unavailableResult(true, 'npm --version', observedAt);
  } else {
    const displayPath = npmPath === 'npm' ? 'npm (command name only)' : npmPath;
    const status: ProbeEvidenceStatus = npmPath === 'npm' ? 'candidate' : 'observed';
    result.npm = readyResult(`path=${displayPath}; version=${npmVersion}`, 'npm --version', observedAt, status);
  }

  const keepassPath = env.KEEPASSXC_CLI_PATH;
  if (typeof keepassPath !== 'string' || keepassPath.length === 0) {
    result.keepassCli = unavailableResult(false, 'keepassxc-cli --version', observedAt, ABSENT_KEEPASS_REASON);
  } else if (!exists(keepassPath)) {
    result.keepassCli = unavailableResult(true, 'keepassxc-cli --version', observedAt, 'configured KeePassXC CLI path does not exist');
  } else {
    const keepassVersion = versionOrUndefined(exec, keepassPath, ['--version']);
    result.keepassCli = keepassVersion
      ? readyResult(`path=${keepassPath}; version=${keepassVersion}`, 'keepassxc-cli --version', observedAt, 'observed')
      : unavailableResult(true, 'keepassxc-cli --version', observedAt);
  }

  let browser: DoctorProbeResult | undefined;
  for (const candidate of browserCandidates(platform, env)) {
    if (!exists(candidate.path)) continue;
    const source = `${candidate.label} --version`;
    const browserVersion = versionOrUndefined(exec, candidate.path, ['--version']);
    browser = browserVersion
      ? readyResult(`path=${candidate.path}; version=${browserVersion}`, source, observedAt, 'observed')
      : unavailableResult(true, source, observedAt);
    break;
  }
  result.browser = browser ?? unavailableResult(false, 'system-browser-detection', observedAt, ABSENT_BROWSER_REASON);

  const gitVersion = versionOrUndefined(exec, 'git', ['--version']);
  result.git = gitVersion
    ? readyResult(`path=git; version=${gitVersion}`, 'git --version', observedAt, 'observed')
    : unavailableResult(true, 'git --version', observedAt);

  return result;
}
