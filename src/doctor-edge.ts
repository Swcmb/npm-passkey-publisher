// SPDX-License-Identifier: GPL-3.0-or-later
import type { Config } from './config.js';
import {
  type DoctorProbeInputs,
  type DoctorProbeResult
} from './doctor.js';
import {
  createDoctorRealProbes,
  type DoctorProbeDeps
} from './doctor-probes.js';

type EdgeEnvironment = Record<string, string | undefined>;

function configured(
  detail: string,
  nextStep: string,
  evidence: string
): DoctorProbeResult {
  return {
    state: 'NEEDS_USER_ACTION',
    detail,
    nextStep,
    evidence
  };
}

function absent(detail: string, nextStep: string): DoctorProbeResult {
  return {
    state: 'NOT_CONFIGURED',
    detail,
    nextStep,
    evidence: 'none'
  };
}

function npmVersion(userAgent: string | undefined): string | undefined {
  const match = userAgent?.match(/(?:^|\s)npm\/([^\s]+)/);
  return match?.[1];
}

/**
 * Composition-root factory. Offline (the default) reuses createLocalDoctorInputs
 * unchanged; opt-in switches overlay bounded real probes and a network-policy
 * block. The caller's injected seams are forwarded, so the whole path is
 * host-independent under test.
 */
function isDoctorProbeDeps(value: DoctorProbeDeps | Config): value is DoctorProbeDeps {
  const depKeys = ['env', 'exec', 'exists', 'now', 'platform', 'nodePath', 'npmPath'] as const;
  return depKeys.some((key) => Object.hasOwn(value, key));
}

/**
 * Unified composition root. Phase 1 callers inject DoctorProbeDeps
 * (env/exec/exists/now/platform/paths); the production-integration line passes
 * (config, env, nodeVersion, nodePath), where config.probeMode === 'local' is an
 * equivalent opt-in to the env flag. Both paths share the SAME bounded real
 * probes, evidence chain and network policy — never a second implementation.
 */
export function createDoctorInputs(
  options: DoctorProbeDeps | Config = {},
  env?: EdgeEnvironment,
  nodeVersion?: string,
  nodePath?: string
): DoctorProbeInputs {
  const isDepsForm = isDoctorProbeDeps(options);
  const deps: DoctorProbeDeps = isDepsForm ? options : {};
  const config = isDepsForm ? undefined : (options as Config);
  const baseEnv = (deps.env ?? env ?? process.env) as NodeJS.ProcessEnv;
  const probeEnv: NodeJS.ProcessEnv = config?.probeMode === 'local'
    ? { ...baseEnv, NPM_PASSKEY_DOCTOR_PROBE_MODE: 'local' }
    : baseEnv;
  // The offline snapshot reflects the real host unless the caller explicitly
  // supplies nodePath; deps.nodePath belongs only to the injected real probes.
  const offline = createLocalDoctorInputs(
    baseEnv as EdgeEnvironment,
    nodeVersion ?? process.version,
    nodePath ?? process.execPath
  );
  const real = createDoctorRealProbes({ ...deps, env: probeEnv });
  const combined = { ...offline, ...real };
  // Phase 1's deps-form contract carries evidence metadata; the legacy
  // config-form callers compare against createLocalDoctorInputs byte-for-byte.
  if (!isDepsForm) return combined;
  return {
    ...combined,
    probeMode: probeEnv.NPM_PASSKEY_DOCTOR_PROBE_MODE === 'local' ? 'local' : 'offline',
    networkProbe: probeEnv.NPM_PASSKEY_DOCTOR_NETWORK_PROBE === '1'
  };
}

export function createLocalDoctorInputs(
  env: EdgeEnvironment = process.env,
  nodeVersion: string = process.version,
  nodePath: string = process.execPath
): DoctorProbeInputs {
  const npmCli = env.npm_execpath;
  const npmVer = npmVersion(env.npm_config_user_agent);
  const registryUrl = env.npm_config_registry;
  const keepassCliPath = env.KEEPASSXC_CLI_PATH;
  const keepassDatabasePath = env.KEEPASSXC_DATABASE_PATH;
  const browserEngine = env.BROWSER_ENGINE ?? env.PLAYWRIGHT_BROWSER;
  const gitContext = env.GIT_DIR ?? env.GIT_WORK_TREE;
  const passkeyCandidate = [
    env.KPEX_PASSKEY_CANDIDATE,
    env.KPEX_PASSKEY_ATTRIBUTE,
    env.KPEX_PASSKEY_METADATA
  ].some((value) => typeof value === 'string' && value.length > 0);

  return {
    node: {
      state: 'READY',
      detail: `path=${nodePath}; version=${nodeVersion}`,
      nextStep: 'none',
      evidence: 'process.version and process.execPath'
    },
    npm: npmCli && npmVer
      ? {
        state: 'READY',
        detail: `path=${npmCli}; version=${npmVer}`,
        nextStep: 'none',
        evidence: 'npm_config_user_agent and npm_execpath'
      }
      : configured(
        'npm path/version is not visible in this environment',
        'run doctor through npm so npm exposes its path and version',
        'environment-only'
      ),
    registry: registryUrl
      ? {
        state: 'READY',
        detail: `url=${registryUrl}`,
        nextStep: 'none',
        evidence: 'npm_config_registry'
      }
      : configured(
        'registry URL is not visible in this environment',
        'run doctor through npm or set npm_config_registry',
        'environment-only'
      ),
    npmLogin: configured(
      'npm login state was not probed in offline/local mode',
      'run an explicitly authorized npm login check',
      'candidate'
    ),
    npmWhoami: configured(
      'npm whoami was not probed in offline/local mode',
      'run an explicitly authorized npm whoami check',
      'candidate'
    ),
    keepassCli: keepassCliPath
      ? configured(
        `configured path=${keepassCliPath}; CLI availability not verified`,
        'verify KeePassXC CLI availability on the manual Windows gate',
        'environment-only'
      )
      : absent(
        'KeePassXC CLI path is not configured',
        'configure an absolute KeePassXC CLI path'
      ),
    keepassGui: configured(
      'KeePassXC GUI/database unlock state was not detected in offline/local mode',
      'inspect GUI and database unlock state on the manual Windows gate',
      'candidate'
    ),
    keepassDatabase: keepassDatabasePath
      ? configured(
        `configured path=${keepassDatabasePath}; unlock state not verified`,
        'verify KeePassXC database unlock on the manual Windows gate',
        'environment-only'
      )
      : absent(
        'KeePassXC database path is not configured',
        'configure an absolute KeePassXC database path'
      ),
    browser: browserEngine
      ? configured(
        `configured browser=${browserEngine}; availability not verified`,
        'verify browser availability on the manual Windows gate',
        'environment-only'
      )
      : absent('browser engine is not configured', 'configure a browser engine'),
    git: gitContext
      ? configured(
        `git context=${gitContext}; state not verified`,
        'verify local Git state on the manual Windows gate',
        'environment-only'
      )
      : absent('Git context is not configured', 'verify local Git state on the manual Windows gate'),
    passkeyMetadata: passkeyCandidate
      ? configured(
        'Passkey metadata candidate detected; this is not proof of a real challenge',
        'run an authorized real npm WebAuthn challenge before claiming readiness',
        'metadata candidate'
      )
      : absent('Passkey metadata candidate was not detected', 'inspect Passkey metadata on the manual Windows gate'),
    credentialChallenge: configured(
      'credential is a candidate until a real npm WebAuthn challenge passes',
      'run the separately authorized real challenge gate',
      'candidate'
    )
  };
}

