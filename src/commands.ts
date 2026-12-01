// SPDX-License-Identifier: GPL-3.0-or-later
import type { BrokerResult } from './authentication-broker.js';
import {
  renderAuthInventory,
  renderAuthSelfTest,
  type AuthInventory,
  type AuthSelfTestReport
} from './auth.js';
import { effectiveConfigPath, serializeConfig, validateConfigText } from './config.js';
import { runDoctor, type DoctorProbeInputs } from './doctor.js';
import { EXIT_CODES } from './exit-codes.js';
import { createKeepassAdapter, type KeepassRoot } from './keepass-adapter.js';
import { createRealKeepassCliRunner } from './keepass-real-cli.js';
import { planManifest, type PlanManifestRequest } from './manifest.js';
import { runNpmExec, type NpmExecRequest } from './npm-exec.js';
import { redact } from './redact.js';
import type { ChallengeRunResult } from './real-challenge.js';
import { runScan, type ScanRequest } from './scan.js';
import type { StageApprovalRecord, StageRecord } from './stage-boundaries.js';
import type { TrustEntry, TrustPreflightRecord } from './trust-boundaries.js';
import {
  runStatus,
  runStatusOverview,
  systemStatusClock,
  verifyRun,
  type StatusOverviewEdgeInputs,
  type StatusOverviewReadModel,
  type VerifyGate
} from './status-workflow.js';

export type CommandStatus = 'available' | 'planned' | 'unsupported';

/** Env var naming the scheduler state database for read-only status/verify routes. */
export const STATUS_STATE_FILE_ENV = 'NPM_PASSKEY_STATE_FILE';

export interface CommandSpec {
  name: string;
  status: CommandStatus;
  inputs: string;
  effects: string;
  confirmations: string;
  pattern: readonly string[];
  /** Hidden aliases route for compatibility but are omitted from canonical help. */
  hidden?: boolean;
  /** Canonical name surfaced by hidden aliases in errors and help assertions. */
  canonicalName?: string;
}

export interface RouteResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** Precomputed, already-redacted reports rendered by the pure C-8 routes. */
export interface BatchRunReport {
  runId: string;
  batchId: string;
  manifestHash: string;
  durableStatus: string;
  realExecution: string;
  writes: number;
  manualGate: string;
  operationCount: number;
}

export interface SchedulerReconciliationView {
  operationId: string;
  reconciled: boolean;
  verdict: string;
  resultState: string;
}

export interface SchedulerOperationView {
  operationId: string;
  state: string;
}

export interface SchedulerResumeReport {
  runId: string;
  runStatus: string;
  requiresConfirmation: boolean;
  reconciliation: readonly SchedulerReconciliationView[];
  nonRepeatableOperations: readonly SchedulerOperationView[];
}

export interface SchedulerCancelReport {
  runId: string;
  runStatus: string;
  skippedOperations: readonly string[];
  untouchedOperations: readonly SchedulerOperationView[];
}

/** Precomputed, already-redacted C-10 publish report rendered by the pure route. */
export interface PublishReport {
  mode: string;
  state: string;
  exitCode: number;
  message: string;
  stageId?: string;
  approvalRecord?: StageApprovalRecord;
  audit: readonly { step: string; detail: string }[];
  writeAttempts: number;
  realWrite: string;
  manualGate: string;
  note: string;
}

export type StageOperation = 'list' | 'inspect' | 'download' | 'approve' | 'reject';

/** Precomputed, already-redacted C-11 stage report rendered by the pure route. */
export interface StageResult {
  operation: StageOperation;
  state: string;
  exitCode: number;
  message: string;
  /** 'recording' (default) or 'real-local' for the opt-in read-only Stage CLI boundary. */
  executionMode: string;
  stageId?: string;
  approvalRecord?: StageApprovalRecord;
  records: readonly StageRecord[];
  /** Parsed npm stage download metadata (download operation only). */
  download?: {
    packageName: string;
    packageVersion: string;
    filename: string;
    size?: number;
    integrity?: string;
    shasum?: string;
    entryCount?: number;
  };
  audit: readonly { step: string; detail: string }[];
  writeAttempts: number;
  realWrite: string;
  manualGate: string;
  bulkApproval: string;
  note: string;
}

export type TrustOperation = 'apply' | 'list' | 'verify' | 'revoke';

export interface TrustResult {
  operation: TrustOperation;
  state: string;
  exitCode: number;
  message: string;
  entries: readonly TrustEntry[];
  findings: readonly string[];
  mutationBlocked: boolean;
  generatedArguments?: readonly string[];
  verified?: TrustPreflightRecord;
  deadline?: { text: string; evidenceSource: string; npmVersion: string };
  writeAttempts: number;
  realWrite: string;
  manualGate: string;
  note: string;
}

/** Precomputed, already-redacted C-13 workflow report rendered by the pure route. */
export interface WorkflowResult {
  state: string;
  exitCode: number;
  message: string;
  yaml: string;
  packageName: string;
  registryScope: string;
  trigger: { event: string; branch?: string };
  reviewedActions: readonly { action: string; sha: string }[];
  runner: string;
  permissions: { contents: string; 'id-token': string };
  oidcMode: string;
  publishCommand: string;
  publishMode: string;
  persistentWriteToken: boolean;
  checks: readonly { id: string; field: string; status: string }[];
  realOidcPublishGate: { status: string; mode: string; detail: string };
  realWrite: string;
  manualGate: string;
  note: string;
  /** Optional bounded-write result; absent for the default no-write route. */
  writeResult?: {
    state: string;
    path: string;
    mode: string;
    realWrite: string;
    manualGate: string;
    message: string;
  };
}

export interface RouteContext {
  childProcessesStarted?: number;
  browserLaunchesStarted?: number;
  credentialAccesses?: number;
  remoteWrites?: number;
  configText?: string;
  configRead?: (path: string) => string | undefined;
  configPath?: string;
  configWrite?: (path: string, text: string) => void;
  effectiveConfigPath?: string;
  /** Opt-in real KeePassXC read inputs built by the CLI edge (or by a test). */
  keepassRead?: { configText?: string; keyfilePath?: string };
  doctorInputs?: DoctorProbeInputs;
  authInventory?: AuthInventory;
  authSelfTest?: AuthSelfTestReport;
  authInputsError?: string;
  /** Precomputed five-module broker result for the auth passkey route. */
  passkeyAuthResult?: BrokerResult;
  passkeyAuthInputsError?: string;
  /** Precomputed result of a real (opt-in) npm 2FA ceremony run by this tool. */
  challengeRun?: ChallengeRunResult;
  scanInputs?: ScanRequest;
  scanInputsError?: string;
  /** Fully built managed npm-exec request from the CLI edge (or a test). */
  execInputs?: NpmExecRequest;
  execInputsError?: string;
  /** Fully built read-only plan request from the CLI edge (or a test). */
  batchPlanInputs?: PlanManifestRequest;
  batchPlanInputsError?: string;
  /** Edge validation exit code (for example policy block 3) preserved by the route. */
  batchPlanInputsExitCode?: number;
  /** Scheduler-edge recording call log; no real side effect is performed. */
  schedulerCalls?: string[];
  /** C-8 scheduler routes: the edge precomputes every value; routes only render. */
  batchRunInputs?: { approvalSource: string };
  batchRunInputsError?: string;
  batchRunInputsExitCode?: number;
  batchRunResult?: BatchRunReport;
  resumeInputs?: { runId: string };
  resumeInputsError?: string;
  resumeInputsExitCode?: number;
  resumeResult?: SchedulerResumeReport;
  cancelInputs?: { runId: string };
  cancelInputsError?: string;
  cancelInputsExitCode?: number;
  cancelResult?: SchedulerCancelReport;
  /** C-10 publish routes: the edge precomputes every value; routes only render. */
  publishResult?: PublishReport;
  publishInputsError?: string;
  publishInputsExitCode?: number;
  /** Recording-only boundary call log; no real write is performed. */
  publishCalls?: string[];
  /** C-11 stage routes: the edge precomputes every value; routes only render. */
  stageResult?: StageResult;
  stageInputsError?: string;
  stageInputsExitCode?: number;
  /** Recording/trapping stage boundary call log; no real write is performed. */
  stageCalls?: string[];
  /** C-12 trust routes: the edge precomputes every value; routes only render. */
  trustResult?: TrustResult;
  trustInputsError?: string;
  trustInputsExitCode?: number;
  /** Recording/trapping trust boundary call log; no real write is performed. */
  trustCalls?: string[];
  /** C-13 workflow routes: the edge precomputes every value; routes only render. */
  workflowResult?: WorkflowResult;
  workflowInputsError?: string;
  workflowInputsExitCode?: number;
  /** Releases the writable state handle once the route result is produced. */
  disposeSchedulerBackend?: () => void;
  spawn?: (...args: unknown[]) => never;
  registry?: { publish?: (...args: unknown[]) => never; write?: (...args: unknown[]) => never };
  statusBackend?: StatusOverviewReadModel;
  statusBackendError?: string;
  statusDebug?: boolean;
  /** Non-secret config/credential snapshots for the no-argument status route. */
  statusOverview?: StatusOverviewEdgeInputs;
  /** Optional Registry read-back gate; absent means real postconditions stay PENDING. */
  verifyGate?: VerifyGate;
  /** Releases the read-only state handle once the route result is produced. */
  disposeStatusBackend?: () => void;
}

export const NO_SIDE_EFFECTS: RouteContext = Object.freeze({
  childProcessesStarted: 0,
  browserLaunchesStarted: 0,
  credentialAccesses: 0,
  remoteWrites: 0
});

export const COMMANDS: readonly CommandSpec[] = Object.freeze([
  { name: 'setup', status: 'available', inputs: 'configuration JSON string', effects: 'local config write: validates configuration then writes non-secret JSON to the local config path; no child processes or remote writes', confirmations: 'none; inline JSON is the explicit configuration', pattern: ['setup', '<json>'] },
  { name: 'config validate', status: 'available', inputs: 'injected or default config text', effects: 'none; pure read-only validation', confirmations: 'none for read-only validation', pattern: ['config', 'validate'] },
  { name: 'doctor', status: 'available', inputs: 'none', effects: 'read-only local environment snapshot; opt-in bounded local version probes, zero Registry calls', confirmations: 'none for read-only inspection', pattern: ['doctor'] },
  { name: 'status', status: 'available', inputs: 'none', effects: 'read-only local overview of account references, validated non-secret config, candidate credential availability, batch runs and Trust records; evidence source and time per section; no remote writes, child processes or secret values', confirmations: 'none for read-only inspection; unavailable local snapshots degrade the report to DEGRADED (exit 4) instead of claiming success', pattern: ['status'] },
  { name: 'status <runId>', status: 'available', inputs: 'stable run id', effects: 'read-only status aggregation over persisted local state; no remote operations', confirmations: 'none for read-only inspection', pattern: ['status', '<runId>'] },
  { name: 'auth test', status: 'available', inputs: 'none; built-in constructed challenge observations', effects: 'read-only local classifier and routing self-check; no child process, browser, credential access, registry call, or real WebAuthn ceremony; real npm WebAuthn challenge stays an explicit user-started manual gate', confirmations: 'none for the read-only self-test; real WebAuthn challenge requires a separate explicit user-started manual gate', pattern: ['auth', 'test'] },
  { name: 'auth list', status: 'available', inputs: 'none', effects: 'read-only provider type inventory from local directory constants; no secret values read, no child processes, no remote writes', confirmations: 'none for read-only inspection', pattern: ['auth', 'list'] },
  { name: 'auth keepass-read', status: 'available', inputs: 'local validated config and NPM_PASSKEY_KEEPASS_KEYFILE from the parent environment', effects: 'opt-in real local KeePassXC keyfile-only read via keepassxc-cli when keepassRealAdapter config is true; no Registry/Stage/OIDC/network; requires NPM_PASSKEY_KEEPASS_KEYFILE; default (gate off) returns NEEDS_USER_ACTION exit 4 with no CLI call', confirmations: 'none; the explicit keepassRealAdapter=true config gate and parent-supplied keyfile path are required; verification stays user-authorized-manual-gate', pattern: ['auth', 'keepass-read'], hidden: true },
  { name: 'auth passkey', status: 'available', inputs: 'no arguments; real challenge source, browser port, confirmation gate and token receiver are injected programmatically by a future Phase B/C adapter', effects: 'runs the five-module AuthenticationBroker with fail-closed defaults: empty challenge source, blocked browser port, manual-only confirmation gate and no webOtp receiver; no real npm challenge, browser launch, KeePassXC access, Registry call or token fabrication; an injected dependency exception becomes a terminal ERROR state', confirmations: 'none for the default read-only contract path; real npm 2FA still requires a user-started challenge and a real KeePassXC passkey confirmation', pattern: ['auth', 'passkey'] },
  { name: 'auth challenge -- <npm args...>', status: 'available', inputs: 'npm arguments after --; opt in with NPM_PASSKEY_REAL_CHALLENGE=1; NPM_PASSKEY_CHALLENGE_BROWSER selects edge (default) or chrome; NPM_PASSKEY_CHALLENGE_TIMEOUT_MS bounds the wait', effects: 'opt-in real npm 2FA ceremony: runs the given npm command under a real PTY so npm emits its Web OTP challenge, extracts the authUrl, dispatches it to a system-installed Edge/Chrome, and lets npm poll its own doneUrl. Default (gate off) starts no process and reports NOT_ATTEMPTED. Never fabricates an assertion or captures a token; a masked authUrl (no TTY) is reported as FAILED', confirmations: 'explicit env opt-in plus a real user confirmation in the KeePassXC desktop app; no automatic confirmation path exists', pattern: ['auth', 'challenge', '--', '<npm args>'] },
  { name: 'exec -- <npm args>', status: 'available', inputs: 'allowlisted npm arguments after -- from the versioned npm command catalog', effects: 'catalog-only npm-exec boundary: by default a recording stand-in runner (no real npm process); opt in with NPM_PASSKEY_REAL_EXEC=1 to launch a real local npm process via the PTY runner for supported read-only shapes. Never a Registry-authenticated operation, provider automation, or global/user npm config access', confirmations: 'managed mode is catalog-only with no confirmation; realExec launches a local process only for supported read-only shapes; manual-only pass-through remains programmatic-only and not exposed on the public CLI', pattern: ['exec', '--', '<npm args>'] },
  { name: 'scan <dir>', status: 'available', inputs: 'package directory and optional --output <file> path', effects: 'read-only local preflight: package.json, Git remote, offline registry availability, publish-path evidence gate and native npm pack --dry-run; writes a sanitized inventory only to the explicitly requested local --output path; zero remote writes', confirmations: 'none for read-only inspection; the --output path is an explicit local write', pattern: ['scan', '<dir>'] },
  { name: 'batch plan <manifest>', status: 'available', inputs: 'local manifest path', effects: 'read-only local manifest read plus pure validation, canonical hashing, risk classification and dry-run report; no npm pack, child process, registry call, or remote write', confirmations: 'none for the read-only dry run; destructive operations are planned-only and require future separate per-action confirmation', pattern: ['batch', 'plan', '<manifest>'] },
  { name: 'batch run', status: 'available', inputs: 'approval boundaries supplied by NPM_PASSKEY_BATCH_APPROVAL or programmatically', effects: 'durable local run record only: no authenticated ceremony, registry write, child process, or remote write from the public CLI; real scheduler execution stays programmatic-only', confirmations: 'unexpired capability bound to manifest hash, operation set, and candidate artifact digest; realExecution stays PENDING with a manual gate', pattern: ['batch', 'run'] },
  { name: 'resume <id>', status: 'available', inputs: 'stable run id', effects: 'read-only reconciliation report over durable local state with an injected synchronous registry boundary; no blind retry and no remote write from the public CLI', confirmations: 'UNKNOWN_OUTCOME stays unresolved when the registry is unavailable; non-repeatable operations are listed for explicit user action', pattern: ['resume', '<id>'] },
  { name: 'cancel <id>', status: 'available', inputs: 'stable run id', effects: 'durable local cancellation: queued operations become SKIPPED and no rollback is attempted', confirmations: 'explicit cancellation only; no rollback claimed', pattern: ['cancel', '<id>'] },
  { name: 'verify --batch <id>', status: 'available', inputs: 'stable batch run id from local durable state', effects: 'read-only postcondition verification over durable local state; a connected Registry gate is queried for observed postconditions with evidence source and time; without an observed read-back the outcome stays PENDING/UNKNOWN_OUTCOME and success is never stubbed', confirmations: 'none for read-only verification; unavailable read-back requires reconciliation (exit 4)', pattern: ['verify', '--batch', '<id>'] },
  { name: 'verify <runId>', status: 'available', inputs: 'stable run id', effects: 'read-only postcondition verification over persisted state; without a connected gate the real gate stays PENDING and success is never stubbed', confirmations: 'none for read-only verification', pattern: ['verify', '<runId>'], hidden: true, canonicalName: 'verify --batch <id>' },
  { name: 'publish bootstrap', status: 'available', inputs: 'local package directory used only as a non-secret label for the recording-only candidate; evidence and confirmations arrive through the CLI edge', effects: 'prepares an in-memory frozen candidate and runs the pure Stage-first workflow with recording/trapping stage and registry boundaries; the default stops at NEEDS_USER_ACTION (exit 4) with zero writes; no remote write, no real npm publish, and no native Stage capability; real Stage writes stay a manual gate', confirmations: 'verified first-Stage placeholder consequence plus an explicit placeholderConsequence confirmation is required before any write; native npm-exec catalog entries remain unsupported', pattern: ['publish', 'bootstrap', '<dir>'] },
  { name: 'publish direct', status: 'available', inputs: 'local package directory used only as a non-secret label for the recording-only candidate; evidence and confirmations arrive through the CLI edge', effects: 'prepares an in-memory frozen candidate and runs the pure direct-first workflow with a trapping write boundary and registry read-back stand-in; the default stops at NEEDS_USER_ACTION (exit 4) with zero writes; no remote write, no real npm publish, and no native direct-publish capability; real writes stay a manual gate', confirmations: 'direct-first requires an explicit mode choice and a separate directRisk confirmation before any write; native npm-exec catalog entries remain unsupported', pattern: ['publish', 'direct', '<dir>'] },
  { name: 'publish stage', status: 'available', inputs: 'local package directory used only as a non-secret label for the recording-only candidate; evidence and confirmations arrive through the CLI edge', effects: 'prepares an in-memory frozen candidate and runs the pure Stage-first workflow with recording/trapping stage and registry boundaries; the public CLI treats each Stage publish as a possible first write and stops at NEEDS_USER_ACTION (exit 4) with zero writes; no remote write, no real npm publish, and no native Stage capability; real Stage writes stay a manual gate', confirmations: 'verified first-Stage placeholder consequence plus an explicit placeholderConsequence confirmation is required before any write; native npm-exec catalog entries remain unsupported', pattern: ['publish', 'stage', '<dir>'] },
  { name: 'stage list', status: 'available', inputs: 'optional account and package filters from the CLI edge; opt in with NPM_PASSKEY_REAL_STAGE=1', effects: 'runs the pure read-only Stage list workflow through a recording boundary by default (zero remote writes, no child process, no Registry call); opt in with NPM_PASSKEY_REAL_STAGE=1 to run a real local `npm stage list --json` read through the PTY runner — still read-only with allowWrites disabled, never a Registry-authenticated or passkey operation; writes stay a manual gate via `auth challenge --`, never automated here', confirmations: 'none for read-only inspection; website bulk approval stays experimental-only-unsupported', pattern: ['stage', 'list'] },
  { name: 'stage inspect', status: 'available', inputs: 'exactly one Stage id; opt in with NPM_PASSKEY_REAL_STAGE=1', effects: 'runs the pure read-only per-ID inspect workflow through a recording boundary by default (zero remote writes, no Registry call); opt in with NPM_PASSKEY_REAL_STAGE=1 to run a real local `npm stage view <id> --json` read through the PTY runner — still read-only with allowWrites disabled; writes stay a manual gate via `auth challenge --`, never automated here', confirmations: 'none for read-only inspection; website bulk approval stays experimental-only-unsupported', pattern: ['stage', 'inspect', '<id>'] },
  { name: 'stage download', status: 'available', inputs: 'exactly one Stage id; opt in with NPM_PASSKEY_REAL_STAGE=1', effects: 'runs the pure read-only per-ID download-metadata workflow through a recording boundary by default (zero remote writes, no Registry call); opt in with NPM_PASSKEY_REAL_STAGE=1 to run a real local `npm stage download <id> --json` read through the PTY runner — parses only the JSON metadata (filename/size/integrity/shasum/entryCount) so a caller can verify a staged artifact before a passkey approval; still read-only with allowWrites disabled; npm writes the tarball bytes into its own PTY working directory, which this tool does not read', confirmations: 'none for read-only inspection; the passkey approval is a separate manual gate via `auth challenge --`', pattern: ['stage', 'download', '<id>'] },
  { name: 'stage approve', status: 'available', inputs: 'exactly one Stage id; approval context and confirmations arrive through the CLI edge', effects: 'recording-only approval workflow: re-hashes the frozen candidate, binds the approval digest and presents a full six-field summary before any write; the default stops at NEEDS_USER_ACTION (exit 4) with zero writes; an explicit approvalSummary confirmation reaches a trapping boundary that records and refuses the write; zero remote writes, no Registry write, and no native Stage capability; bulk approval is experimental-only-unsupported', confirmations: 'review the full redacted package, version, Stage id, tarball hash, target account and manifest hash summary before approval; website bulk approval stays experimental-only-unsupported', pattern: ['stage', 'approve', '<id>'] },
  { name: 'stage reject', status: 'available', inputs: 'exactly one Stage id', effects: 'recording-only per-ID rejection workflow; the default stops at NEEDS_USER_ACTION (exit 4) with zero writes; a separate rejectDestructive confirmation reaches a trapping boundary that records and refuses the write; zero remote writes and no native Stage capability', confirmations: 'a separate destructive-action confirmation is required for each Stage id; no bulk rejection; website bulk approval stays experimental-only-unsupported', pattern: ['stage', 'reject', '<id>'] },
  { name: 'trust apply <package>', status: 'available', inputs: 'package, repository, workflow and account from the CLI edge', effects: 'runs the pure stage-only Trust apply workflow through a recording boundary: read capability preflight (npm version, package existence, 2FA, write permission, repo/workflow identity, CLI/site capability), read-only trust discovery and a conflict stop; the default stops at USAGE_REJECTED (exit 2, zero writes) until the explicit stageOnlyTrust confirmation is supplied; an explicit confirmation reaches a trapping boundary that records and refuses the write; zero remote writes and no native Trust capability; --allow-publish is never implied or generated', confirmations: 'an explicit stageOnlyTrust confirmation (permission is always stage-only) is required before any write; an existing Trust entry or multiple/conflicting entries stop automatic mutation; native npm-exec catalog entries remain unsupported', pattern: ['trust', 'apply', '<package>'] },
  { name: 'trust list', status: 'available', inputs: 'optional account and package filters from the CLI edge', effects: 'runs the pure read-only Trust list workflow through a recording boundary; zero remote writes, no child process, no Registry call, and no native Trust capability; the default returns zero recording-only entries and real Trust state stays a manual gate', confirmations: 'none for read-only inspection', pattern: ['trust', 'list'] },
  { name: 'trust verify <package>', status: 'available', inputs: 'exactly one package name', effects: 'CLI-only alias that renders the real read-only Trust list boundary through a recording stand-in; zero remote writes, no Registry call, no native Trust capability, and no fabricated npm trust verify subcommand', confirmations: 'none for read-only verification', pattern: ['trust', 'verify', '<package>'] },
  { name: 'trust revoke <package>', status: 'available', inputs: 'exactly one package name', effects: 'runs the pure Trust revoke workflow; the default stops at USAGE_REJECTED (exit 2, zero writes) until its own revokeDestructive confirmation is supplied, and even then FR-19 forbids revoking existing Trust so the automated core reports read-only findings and never mutates; zero remote writes and no native Trust capability', confirmations: 'a separate destructive-action confirmation is required; the tool MUST NOT revoke existing Trust, so real revoke is a manual gate', pattern: ['trust', 'revoke', '<package>'] },
  { name: 'inspect', status: 'available', inputs: 'exactly one Stage id (hidden legacy alias)', effects: 'same recording-only read-only inspect workflow as stage inspect; zero remote writes and no native Stage capability', confirmations: 'none for read-only inspection', pattern: ['inspect', '<id>'], hidden: true, canonicalName: 'stage inspect' },
  { name: 'approve', status: 'available', inputs: 'exactly one Stage id (hidden legacy alias)', effects: 'same confirmation-gated recording-only approval workflow as stage approve; zero remote writes and no native Stage capability', confirmations: 'the same full six-field approval summary confirmation as stage approve', pattern: ['approve', '<id>'], hidden: true, canonicalName: 'stage approve' },
  { name: 'reject', status: 'available', inputs: 'exactly one Stage id (hidden legacy alias)', effects: 'same confirmation-gated recording-only rejection workflow as stage reject; zero remote writes and no native Stage capability', confirmations: 'the same separate destructive-action confirmation as stage reject', pattern: ['reject', '<id>'], hidden: true, canonicalName: 'stage reject' },
  { name: 'list', status: 'available', inputs: 'optional scope (hidden legacy alias)', effects: 'same recording-only read-only Trust list workflow as trust list; zero remote writes and no native Trust capability', confirmations: 'none for read-only inspection', pattern: ['list'], hidden: true, canonicalName: 'trust list' },
  { name: 'revoke', status: 'available', inputs: 'exactly one package name (hidden legacy alias)', effects: 'same recording-only Trust revoke workflow as trust revoke; the tool MUST NOT revoke existing Trust, so real revoke is a manual gate', confirmations: 'the same separate destructive-action confirmation as trust revoke', pattern: ['revoke', '<package>'], hidden: true, canonicalName: 'trust revoke' },
  { name: 'workflow generate', status: 'available', inputs: 'caller-supplied reviewed full-SHA action table, package name, trigger, optional registry scope and optional publishMode (stage-only by default; explicit direct opt-in) via NPM_PASSKEY_WORKFLOW_INPUT JSON; the tool never invents or fetches Action SHAs', effects: 'pure local generation of a generated-template-only GitHub Actions OIDC workflow plus a fail-closed static policy check: GitHub-hosted runner, contents: read and id-token: write, native npm OIDC publish with provenance and no long-lived token; default stage-only emits npm stage publish, explicit direct emits exactly one npm publish --provenance and still passes all 9 checks; no file write, no child process, no GitHub Actions run and no real OIDC publish; the real publish gate stays PENDING/manual', confirmations: 'none for local template generation; a direct-publish template is a structural opt-in only and never publishes by itself; the real OIDC publish is a separate manual gate requiring user-configured npm Trusted Publisher with publish permission and an authorized GitHub-hosted run', pattern: ['workflow', 'generate'] },
  { name: 'token', status: 'planned', inputs: 'native npm token arguments', effects: 'none in this task; future catalogued npm operation', confirmations: 'future risk-specific confirmation', pattern: ['token'] },
  { name: 'package', status: 'planned', inputs: 'native npm package arguments', effects: 'none in this task; future catalogued npm operation', confirmations: 'future risk-specific confirmation', pattern: ['package'] },
  { name: 'profile', status: 'planned', inputs: 'native npm profile arguments', effects: 'none in this task; future catalogued npm operation', confirmations: 'future risk-specific confirmation', pattern: ['profile'] },
  { name: 'token list', status: 'unsupported', inputs: 'native npm token list arguments from the caller', effects: 'none; the native npm token family is declared for coverage only and has no verified upstream evidence or contract test here, so it exits 4 without any process, registry call, or write; per SPEC no persistent npm write token is created', confirmations: 'none; an unsupported command is never executed', pattern: ['token', 'list'] },
  { name: 'token create', status: 'unsupported', inputs: 'native npm token create arguments from the caller', effects: 'none; creating a long-lived npm write token is explicitly forbidden by FR-20 and this command has no verified upstream evidence or contract test, so it exits 4 with no process, registry call, or write', confirmations: 'none; an unsupported command is never executed', pattern: ['token', 'create'] },
  { name: 'token revoke', status: 'unsupported', inputs: 'native npm token revoke arguments from the caller', effects: 'none; the native npm token family is declared for coverage only and has no verified upstream evidence or contract test here, so it exits 4 without any process, registry call, or write', confirmations: 'none; an unsupported command is never executed', pattern: ['token', 'revoke'] },
  { name: 'package access', status: 'unsupported', inputs: 'native npm access arguments from the caller', effects: 'none; native npm package access is declared for coverage only and has no verified upstream evidence or contract test here, so it exits 4 with no process, registry call, or write', confirmations: 'none; an unsupported command is never executed', pattern: ['package', 'access'] },
  { name: 'package owner', status: 'unsupported', inputs: 'native npm owner arguments from the caller', effects: 'none; native npm owner management is declared for coverage only and has no verified upstream evidence or contract test here, so it exits 4 with no process, registry call, or write', confirmations: 'none; an unsupported command is never executed', pattern: ['package', 'owner'] },
  { name: 'package deprecate', status: 'unsupported', inputs: 'native npm deprecate arguments from the caller', effects: 'none; native npm package deprecate/undeprecate is declared for coverage only and has no verified upstream evidence or contract test here, so it exits 4 with no process, registry call, or write', confirmations: 'none; an unsupported command is never executed', pattern: ['package', 'deprecate'] },
  { name: 'package dist-tag', status: 'unsupported', inputs: 'native npm dist-tag arguments from the caller', effects: 'none; native npm dist-tag management is declared for coverage only and has no verified upstream evidence or contract test here, so it exits 4 with no process, registry call, or write', confirmations: 'none; an unsupported command is never executed', pattern: ['package', 'dist-tag'] },
  { name: 'package unpublish', status: 'unsupported', inputs: 'native npm unpublish arguments from the caller', effects: 'none; native npm unpublish is destructive and declared for coverage only with no verified upstream evidence or contract test here, so it exits 4 with no process, registry call, or write', confirmations: 'none; an unsupported command is never executed', pattern: ['package', 'unpublish'] },
  { name: 'profile get', status: 'unsupported', inputs: 'native npm profile get arguments from the caller', effects: 'none; native npm profile query is declared for coverage only and has no verified upstream evidence or contract test here, so it exits 4 with no process, registry call, or write', confirmations: 'none; an unsupported command is never executed', pattern: ['profile', 'get'] },
  { name: 'profile set', status: 'unsupported', inputs: 'native npm profile set arguments from the caller', effects: 'none; native npm profile mutation is declared for coverage only and has no verified upstream evidence or contract test here, so it exits 4 with no process, registry call, or write', confirmations: 'none; an unsupported command is never executed', pattern: ['profile', 'set'] },
  { name: '2fa enable', status: 'unsupported', inputs: 'native npm 2fa enable arguments from the caller', effects: 'none; native npm 2FA management is declared for coverage only and has no verified upstream evidence or contract test here, so it exits 4 with no process, registry call, or write', confirmations: 'none; an unsupported command is never executed', pattern: ['2fa', 'enable'] },
  { name: 'owner ls', status: 'unsupported', inputs: 'native npm owner ls arguments from the caller', effects: 'none; native npm owner listing is declared for coverage only and has no verified upstream evidence or contract test here, so it exits 4 with no process, registry call, or write', confirmations: 'none; an unsupported command is never executed', pattern: ['owner', 'ls'] },
  { name: 'team create', status: 'unsupported', inputs: 'native npm team arguments from the caller', effects: 'none; native npm team/organization operations are declared for coverage only and have no verified upstream evidence or contract test here, so they exit 4 with no process, registry call, or write', confirmations: 'none; an unsupported command is never executed', pattern: ['team', 'create'] },
  { name: 'org members ls', status: 'unsupported', inputs: 'native npm org arguments from the caller', effects: 'none; native npm team/organization operations are declared for coverage only and have no verified upstream evidence or contract test here, so they exit 4 with no process, registry call, or write', confirmations: 'none; an unsupported command is never executed', pattern: ['org', 'members', 'ls'] },
  { name: 'view dist-tags', status: 'unsupported', inputs: 'native npm view dist-tags arguments from the caller', effects: 'none; native npm registry packument/dist-tag reads beyond the supported view-version shape are declared for coverage only and have no verified upstream evidence or contract test here, so they exit 4 with no process, registry call, or write', confirmations: 'none; an unsupported command is never executed', pattern: ['view', 'dist-tags'] }
]);

function isPlaceholder(segment: string): boolean {
  return segment.startsWith('<') && segment.endsWith('>');
}

function matchPattern(pattern: readonly string[], args: readonly string[]): boolean {
  const variadic = pattern.length > 0 && pattern[pattern.length - 1] === '<npm args>';
  if (variadic) {
    const prefix = pattern.slice(0, -1);
    if (args.length < prefix.length + 1) return false;
    if (!prefix.every((segment, index) => isPlaceholder(segment) || segment === args[index])) return false;
    return true;
  }
  if (pattern.length !== args.length) return false;
  return pattern.every((segment, index) => isPlaceholder(segment) || segment === args[index]);
}

export function renderHelp(): string {
  const lines = [
    'npm-passkey - npm authentication broker and release orchestrator',
    '',
    'Usage: npm-passkey <command> [arguments]',
    '',
    'Status labels: available (implemented), planned/unsupported (no side effects, exit 4).',
    '',
    'Commands:'
  ];
  const seen = new Set<string>();
  for (const command of COMMANDS) {
    if (command.hidden === true) continue;
    if (seen.has(command.name)) continue;
    seen.add(command.name);
    lines.push(`- ${command.name} [${command.status}]`);
    lines.push(`  Inputs: ${command.inputs}`);
    lines.push(`  Effects: ${command.effects}`);
    lines.push(`  Confirmations: ${command.confirmations}`);
  }
  lines.push('');
  lines.push('Normal operation is terminal-only; no GUI is required.');
  lines.push('Exit codes: 0 success, 1 operational failure, 2 usage/config error, 3 policy block, 4 user action/unresolved.');
  return `${lines.join('\n')}\n`;
}

export function renderUnknownCommand(command: string): string {
  return `UNKNOWN COMMAND: ${redact(command)}\nUse --help to list supported commands.\n`;
}

export function renderUnsupportedCommand(name: string): string {
  return `UNSUPPORTED: ${name} is planned but not implemented\n`;
}

function renderUsageError(message: string): string {
  return `${redact(message)}\nUse --help for command shapes.\n`;
}

/**
 * Read-only status/verify inspection (T-16). Pure and injectable: the read
 * model comes from the route context, no remote operations are performed, and
 * without a connected verify gate the real gate stays PENDING (never success).
 */
function routeStatusInspection(runId: string, context: RouteContext, kind: 'status' | 'verify'): RouteResult {
  if (context.statusBackend === undefined) {
    const detail = context.statusBackendError ??
      `no state file configured; set ${STATUS_STATE_FILE_ENV} to the scheduler state database path`;
    return {
      exitCode: EXIT_CODES.usageError,
      stdout: '',
      stderr: renderUsageError(`${kind.toUpperCase()} USAGE ERROR: ${detail}`)
    };
  }
  const result = kind === 'status'
    ? runStatus(runId, {
      readModel: context.statusBackend,
      clock: systemStatusClock(),
      debug: context.statusDebug === true
    })
    : verifyRun(runId, {
      readModel: context.statusBackend,
      clock: systemStatusClock(),
      ...(context.verifyGate === undefined ? {} : { gate: context.verifyGate })
    });
  if (result.ok) {
    return { exitCode: result.exitCode, stdout: `${result.output}\n`, stderr: '' };
  }
  return { exitCode: result.exitCode, stdout: '', stderr: `${result.error}\n` };
}

/**
 * C-9 no-argument status route. A missing state backend is a fail-closed
 * usage error; an available backend plus injected non-secret snapshots produce
 * a truthful overview whose degraded sections keep exit 4 (or exit 3 for a
 * config secret policy block) rather than a stubbed success.
 */
function routeStatusOverview(context: RouteContext): RouteResult {
  if (context.statusBackend === undefined) {
    const detail = context.statusBackendError ??
      `no state file configured; set ${STATUS_STATE_FILE_ENV} to the scheduler state database path`;
    return {
      exitCode: EXIT_CODES.usageError,
      stdout: '',
      stderr: renderUsageError(`STATUS USAGE ERROR: ${detail}`)
    };
  }
  if (context.statusOverview === undefined) {
    return {
      exitCode: EXIT_CODES.usageError,
      stdout: '',
      stderr: renderUsageError('STATUS USAGE ERROR: no local status overview snapshots were configured')
    };
  }
  const result = runStatusOverview({
    readModel: context.statusBackend,
    config: context.statusOverview.config,
    credentials: context.statusOverview.credentials,
    clock: systemStatusClock()
  });
  if (result.ok) {
    return { exitCode: result.exitCode, stdout: `${result.output}\n`, stderr: '' };
  }
  return { exitCode: result.exitCode, stdout: '', stderr: `${result.error}\n` };
}

function routeSetup(args: readonly string[], context: RouteContext): RouteResult {
  const rawJson = context.configText ?? args.slice(1).join(' ');
  if (rawJson.length === 0) {
    return {
      exitCode: EXIT_CODES.usageError,
      stdout: '',
      stderr: renderUsageError('MISSING ARGUMENT: setup <json> requires an inline configuration JSON string.')
    };
  }

  const validation = validateConfigText(rawJson);
  if (!validation.ok) {
    return { exitCode: validation.exitCode, stdout: '', stderr: `${validation.error}\n` };
  }

  const configPath = context.configPath ?? effectiveConfigPath();
  const write = context.configWrite;
  if (write === undefined) {
    return {
      exitCode: EXIT_CODES.operationalFailure,
      stdout: '',
      stderr: 'OPERATIONAL FAILURE: setup has no local config writer.\n'
    };
  }
  try {
    write(configPath, serializeConfig(validation.config));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      exitCode: EXIT_CODES.operationalFailure,
      stdout: '',
      stderr: `OPERATIONAL FAILURE: ${redact(detail)}\n`
    };
  }
  return {
    exitCode: EXIT_CODES.success,
    stdout: `CONFIG WRITTEN: ${redact(configPath)}\n`,
    stderr: ''
  };
}

function routeConfigValidation(context: RouteContext): RouteResult {
  const configPath = context.effectiveConfigPath ?? effectiveConfigPath();
  const validation = validateConfigText(
    context.configText ?? '',
    context.configRead ?? (() => undefined)
  );
  if (validation.ok) {
    return {
      exitCode: EXIT_CODES.success,
      stdout: `CONFIG VALID: schemaVersion ${validation.config.schemaVersion}; effective path ${redact(configPath)}\n`,
      stderr: ''
    };
  }
  return {
    exitCode: validation.exitCode,
    stdout: '',
    stderr: `${validation.error}\n`
  };
}

/**
 * C-4 read-only auth routes. Inventory and self-test inputs are injected by
 * the CLI edge (or by tests); this module only renders pure local results and
 * never selects a provider, captures a secret, or contacts a remote service.
 */
function routeAuthList(context: RouteContext): RouteResult {
  if (context.authInventory === undefined) {
    const detail = context.authInputsError ?? 'no local provider directory was configured';
    return {
      exitCode: EXIT_CODES.usageError,
      stdout: '',
      stderr: renderUsageError(`AUTH USAGE ERROR: ${detail}`)
    };
  }
  return { exitCode: EXIT_CODES.success, stdout: renderAuthInventory(context.authInventory), stderr: '' };
}

function routeAuthTest(context: RouteContext): RouteResult {
  if (context.authSelfTest === undefined) {
    const detail = context.authInputsError ?? 'no local classifier self-test was configured';
    return {
      exitCode: EXIT_CODES.usageError,
      stdout: '',
      stderr: renderUsageError(`AUTH USAGE ERROR: ${detail}`)
    };
  }
  return {
    exitCode: context.authSelfTest.ok ? EXIT_CODES.success : EXIT_CODES.operationalFailure,
    stdout: renderAuthSelfTest(context.authSelfTest),
    stderr: ''
  };
}

function routeAuthChallenge(context: RouteContext): RouteResult {
  const run = context.challengeRun;
  if (run === undefined) {
    return {
      exitCode: EXIT_CODES.usageError,
      stdout: '',
      stderr: renderUsageError('AUTH CHALLENGE USAGE ERROR: no challenge run result was produced')
    };
  }
  const lines = [
    'AUTH CHALLENGE RUN:',
    `state=${run.state}`,
    `argv=${run.argv.map((token) => redact(token)).join(' ')}`,
    ...(run.challenge === undefined ? [] : [
      `challenge.authUrl=${redact(run.challenge.authUrl)}`,
      ...(run.challenge.doneUrl === undefined ? [] : [`challenge.doneUrl=${redact(run.challenge.doneUrl)}`])
    ]),
    ...(run.browserOk === undefined ? [] : [`browser.ok=${String(run.browserOk)}`]),
    ...(run.browserNote === undefined ? [] : [`browser.note=${redact(run.browserNote)}`]),
    ...(run.npmExitCode === undefined ? [] : [`npm.exitCode=${String(run.npmExitCode)}`]),
    ...(run.redacted === true ? ['authUrl.redacted=true (child had no TTY; no challenge could be dispatched)'] : []),
    ...run.notes.map((note) => `note=${redact(note)}`),
    ...(run.outputTail === undefined ? [] : ['--- npm output tail ---', redact(run.outputTail)])
  ];
  // Only npm's own exit 0 plus an observed-and-dispatched challenge counts as
  // completed. `NO_CHALLENGE_REQUIRED` is also a real npm exit 0 (the command
  // simply did not need 2FA), so it maps to success. Everything else is a
  // user-action or operational gate.
  const exitCode = run.state === 'COMPLETED' || run.state === 'NO_CHALLENGE_REQUIRED'
    ? EXIT_CODES.success
    : run.state === 'FAILED'
      ? EXIT_CODES.operationalFailure
      : EXIT_CODES.userActionRequired;
  return { exitCode, stdout: `${lines.join('\n')}\n`, stderr: '' };
}

/**
 * Five-module passkey broker route. The edge has already run the broker and
 * precomputed its redacted result; this function only renders it. No browser,
 * credential, Registry or token boundary is reachable from here. The default
 * fail-closed result stays a user-action gate, never a claimed success.
 */
function routeAuthPasskey(context: RouteContext): RouteResult {
  const result = context.passkeyAuthResult;
  if (result === undefined) {
    const detail = context.passkeyAuthInputsError ?? 'no passkey authentication inputs were configured';
    return {
      exitCode: EXIT_CODES.usageError,
      stdout: '',
      stderr: renderUsageError(`AUTH PASSKEY USAGE ERROR: ${detail}`)
    };
  }
  const lines = [
    'AUTH PASSKEY BROKER RESULT:',
    `state=${redact(result.state)}`,
    `evidence=${redact(result.evidence)}`,
    `tokenReceived=${String(result.tokenReceived)}`,
    ...(result.challenge === undefined ? [] : [
      `challenge.status=${redact(result.challenge.status)}`,
      `challenge.evidence=${redact(result.challenge.evidence)}`
    ]),
    ...(result.browser === undefined ? [] : [`browser.ok=${String(result.browser.ok)}`]),
    ...(result.confirmation === undefined ? [] : [`confirmation.outcome=${redact(result.confirmation.outcome)}`]),
    `note=${redact(result.note)}`,
    'realServiceGate=PENDING (no real npm challenge or KeePassXC passkey was supplied)'
  ];
  return {
    exitCode: result.state === 'COMPLETED' ? EXIT_CODES.success : EXIT_CODES.userActionRequired,
    stdout: `${lines.join('\n')}\n`,
    stderr: ''
  };
}

/**
 * Opt-in real KeePassXC read route. The enablement gate is evaluated before any
 * adapter or CLI runner is created: gate off, invalid config or a missing
 * keyfile fail closed with exit 4/2/3 and never reach a child process.
 */
function routeKeepassRead(context: RouteContext): RouteResult {
  const inputs = context.keepassRead;
  const validation = validateConfigText(inputs?.configText ?? '', () => undefined);
  if (!validation.ok) {
    return { exitCode: validation.exitCode, stdout: '', stderr: `${validation.error}\n` };
  }
  const config = validation.config;
  if (config.keepassRealAdapter !== true) {
    return {
      exitCode: EXIT_CODES.userActionRequired,
      stdout: '',
      stderr: 'KEEPASS NEEDS_USER_ACTION: keepassRealAdapter is off; no KeePassXC CLI call was made. Enable it explicitly in config and supply NPM_PASSKEY_KEEPASS_KEYFILE.\n'
    };
  }
  const keyfilePath = inputs?.keyfilePath;
  if (keyfilePath === undefined || keyfilePath.length === 0) {
    return {
      exitCode: EXIT_CODES.userActionRequired,
      stdout: '',
      stderr: 'KEEPASS NEEDS_USER_ACTION: NPM_PASSKEY_KEEPASS_KEYFILE is required for the opt-in keyfile-only read; no CLI call was made.\n'
    };
  }

  const root: KeepassRoot = {
    cliPath: config.keepassCliPath,
    databasePath: config.databasePath,
    entryReference: config.entryReference,
    keyfilePath
  };
  const result = createKeepassAdapter({ verification: 'user-authorized-manual-gate' }).inspectEntry({
    root,
    operation: 'entry-metadata',
    argv: [],
    env: {},
    cli: createRealKeepassCliRunner()
  });
  if (!result.ok) {
    return { exitCode: result.exitCode, stdout: '', stderr: `${redact(result.error)}\n` };
  }
  return {
    exitCode: result.exitCode,
    stdout: `${result.stdout.join('\n')}\n`,
    stderr: ''
  };
}

/**
 * C-3 read-only scan route. All real reads/writes are injected by the CLI
 * edge (or by tests); this route only dispatches to the pure scan core and
 * reports its sanitized result. No registry protocol or npm command lives here.
 */
function routeScan(context: RouteContext): RouteResult {
  if (context.scanInputs === undefined) {
    const detail = context.scanInputsError ?? 'no local scan boundaries were configured';
    return {
      exitCode: EXIT_CODES.usageError,
      stdout: '',
      stderr: renderUsageError(`SCAN USAGE ERROR: ${detail}`)
    };
  }
  const result = runScan(context.scanInputs);
  if (!result.ok) {
    return {
      exitCode: result.exitCode,
      stdout: '',
      stderr: `${redact(result.error)}\n`
    };
  }
  return { exitCode: result.exitCode, stdout: result.stdout, stderr: '' };
}

/**
 * C-5 managed exec route. The request is built by the CLI edge; this function
 * only dispatches to the pure npm-exec boundary and renders its already
 * redacted result. It never echoes raw argv and performs no side effects of
 * its own.
 */
function routeExec(context: RouteContext): RouteResult {
  if (context.execInputs === undefined) {
    const detail = context.execInputsError ?? 'no managed npm-exec request was configured';
    return {
      exitCode: EXIT_CODES.usageError,
      stdout: '',
      stderr: renderUsageError(`EXEC USAGE ERROR: ${detail}`)
    };
  }
  const result = runNpmExec(context.execInputs);
  if (!result.ok) {
    return { exitCode: result.exitCode, stdout: '', stderr: `${redact(result.error)}\n` };
  }
  const lines = [
    result.catalogEntryId === undefined
      ? 'NPM EXEC RESULT: mode=manual-only'
      : `NPM EXEC RESULT: catalogEntryId=${redact(result.catalogEntryId)}`,
    `verification=${result.verification}`,
    `manualGate=${result.manualGate}`,
    ...result.stdout.map((line) => `stdout: ${redact(line)}`),
    ...result.stderr.map((line) => `stderr: ${redact(line)}`),
    `note: ${redact(result.note)}`
  ];
  return { exitCode: result.exitCode, stdout: `${lines.join('\n')}\n`, stderr: '' };
}

/**
 * C-6 read-only planning route. The request is built by the CLI edge; this
 * function only dispatches to the pure manifest planner and renders its
 * already-redacted dry-run report. It never echoes raw manifest text or argv
 * and performs no side effects of its own.
 */
function routeBatchPlan(context: RouteContext): RouteResult {
  if (context.batchPlanInputs === undefined) {
    const detail = context.batchPlanInputsError ?? 'no read-only plan request was configured';
    return {
      exitCode: context.batchPlanInputsExitCode ?? EXIT_CODES.usageError,
      stdout: '',
      stderr: renderUsageError(`BATCH PLAN USAGE ERROR: ${detail}`)
    };
  }
  const result = planManifest(context.batchPlanInputs);
  if (!result.ok) {
    return { exitCode: result.exitCode, stdout: '', stderr: `${redact(result.error)}\n` };
  }
  return { exitCode: EXIT_CODES.success, stdout: result.report, stderr: '' };
}

function renderSchedulerRouteError(name: string, detail: string, exitCode: number): RouteResult {
  const label = exitCode === EXIT_CODES.policyBlock
    ? `${name} POLICY BLOCK`
    : exitCode === EXIT_CODES.userActionRequired
      ? `${name} NEEDS USER ACTION`
      : `${name} USAGE ERROR`;
  return {
    exitCode,
    stdout: '',
    stderr: `${label}: ${redact(detail)}\nUse --help for command shapes.\n`
  };
}

/**
 * C-8 batch run route. All store access and approval validation happen in the
 * synchronous edge; this function only renders the precomputed, redacted
 * report. No executor, registry call, or process boundary is reachable here.
 */
function routeBatchRun(context: RouteContext): RouteResult {
  if (context.batchRunResult === undefined) {
    return renderSchedulerRouteError(
      'BATCH RUN',
      context.batchRunInputsError ?? 'no approved batch run request was configured',
      context.batchRunInputsExitCode ?? EXIT_CODES.usageError
    );
  }
  const result = context.batchRunResult;
  const lines = [
    'BATCH RUN LOCAL RECORD: approval=verified',
    `runId=${redact(result.runId)}`,
    `batchId=${redact(result.batchId)}`,
    `manifestHash=${redact(result.manifestHash)}`,
    `durableStatus=${redact(result.durableStatus)}`,
    `realExecution=${redact(result.realExecution)}`,
    `writes=${result.writes}`,
    `manualGate=${redact(result.manualGate)}`,
    `operations=${result.operationCount}`,
    `note=${redact('no authenticated or remote write; programmatic scheduler execution requires a separate explicit gate')}`
  ];
  return { exitCode: EXIT_CODES.success, stdout: `${lines.join('\n')}\n`, stderr: '' };
}

/** C-8 resume route: renders a synchronous reconciliation report, never retries. */
function routeResume(context: RouteContext): RouteResult {
  if (context.resumeResult === undefined) {
    return renderSchedulerRouteError(
      'RESUME',
      context.resumeInputsError ?? 'no durable resume request was configured',
      context.resumeInputsExitCode ?? EXIT_CODES.usageError
    );
  }
  const result = context.resumeResult;
  const lines = [
    `RESUME REPORT: runId=${redact(result.runId)}`,
    `runStatus=${redact(result.runStatus)}`,
    `requiresConfirmation=${result.requiresConfirmation}`,
    ...result.reconciliation.map((decision) => (
      `reconciliation: operationId=${redact(decision.operationId)} state=${redact(decision.resultState)} `
      + `verdict=${redact(decision.verdict)} reconciled=${decision.reconciled}`
    )),
    `nonRepeatableOperations: ${result.nonRepeatableOperations
      .map((operation) => `${redact(operation.operationId)}@${redact(operation.state)}`).join(',') || 'none'}`,
    `note=${redact('no blind retry from the public CLI; reconciliation is read-only')}`
  ];
  return { exitCode: EXIT_CODES.success, stdout: `${lines.join('\n')}\n`, stderr: '' };
}

/** C-8 cancel route: renders durable cancellation without claiming rollback. */
function routeCancel(context: RouteContext): RouteResult {
  if (context.cancelResult === undefined) {
    return renderSchedulerRouteError(
      'CANCEL',
      context.cancelInputsError ?? 'no durable cancel request was configured',
      context.cancelInputsExitCode ?? EXIT_CODES.usageError
    );
  }
  const result = context.cancelResult;
  const lines = [
    `CANCEL REPORT: runId=${redact(result.runId)}`,
    `runStatus=${redact(result.runStatus)}`,
    `skippedOperations=${result.skippedOperations.map((id) => redact(id)).join(',') || 'none'}`,
    `untouchedOperations=${result.untouchedOperations
      .map((operation) => `${redact(operation.operationId)}@${redact(operation.state)}`).join(',') || 'none'}`,
    `rollback=${redact('no rollback claimed; queued writes stopped; in-flight outcomes remain unresolved')}`
  ];
  return { exitCode: EXIT_CODES.success, stdout: `${lines.join('\n')}\n`, stderr: '' };
}

/**
 * C-10 publish routes. The edge builds the request, runs the pure workflow and
 * precomputes a redacted report; this module only renders it. No process,
 * registry, or filesystem write boundary is reachable from here.
 */
function routePublish(mode: 'bootstrap' | 'stage' | 'direct', context: RouteContext): RouteResult {
  const label = `PUBLISH ${mode.toUpperCase()}`;
  if (context.publishResult === undefined) {
    const exitCode = context.publishInputsExitCode ?? EXIT_CODES.usageError;
    const prefix = exitCode === EXIT_CODES.policyBlock
      ? `${label} POLICY BLOCK`
      : exitCode === EXIT_CODES.userActionRequired
        ? `${label} NEEDS USER ACTION`
        : `${label} USAGE ERROR`;
    return {
      exitCode,
      stdout: '',
      stderr: `${prefix}: ${redact(context.publishInputsError ?? 'no publish request was configured')}\nUse --help for command shapes.\n`
    };
  }
  const result = context.publishResult;
  const lines = [
    `${label} RECORDING RESULT: state=${redact(result.state)} exitCode=${result.exitCode}`,
    `message=${redact(result.message)}`,
    ...(result.stageId === undefined ? [] : [`stageId=${redact(result.stageId)}`]),
    `writeAttempts=${result.writeAttempts}`,
    `realWrite=${redact(result.realWrite)}`,
    `manualGate=${redact(result.manualGate)}`,
    `note=${redact(result.note)}`,
    ...result.audit.map((item) => `audit: step=${redact(item.step)} detail=${redact(item.detail)}`)
  ];
  return { exitCode: result.exitCode, stdout: `${lines.join('\n')}\n`, stderr: '' };
}

function routePublishBootstrap(context: RouteContext): RouteResult {
  return routePublish('bootstrap', context);
}

function routePublishStage(context: RouteContext): RouteResult {
  return routePublish('stage', context);
}

function routePublishDirect(context: RouteContext): RouteResult {
  return routePublish('direct', context);
}

/**
 * C-11 stage routes. The edge builds the request, runs the pure workflow and
 * precomputes a redacted report; this module only renders it. No process,
 * Registry, or filesystem write boundary is reachable from here.
 */
function routeStage(operation: StageOperation, context: RouteContext): RouteResult {
  const label = `STAGE ${operation.toUpperCase()}`;
  if (context.stageResult === undefined) {
    const exitCode = context.stageInputsExitCode ?? EXIT_CODES.usageError;
    let prefix: string;
    if (exitCode === EXIT_CODES.policyBlock) {
      prefix = `${label} POLICY BLOCK`;
    } else if (exitCode === EXIT_CODES.userActionRequired) {
      prefix = `${label} NEEDS USER ACTION`;
    } else if (exitCode === EXIT_CODES.operationalFailure) {
      prefix = `${label} OPERATIONAL FAILURE`;
    } else {
      prefix = `${label} USAGE ERROR`;
    }
    return {
      exitCode,
      stdout: '',
      stderr: `${prefix}: ${redact(context.stageInputsError ?? 'no stage request was configured')}\nUse --help for command shapes.\n`
    };
  }
  const result = context.stageResult;
  const record = result.approvalRecord;
  const lines = [
    `${label} RECORDING RESULT: state=${redact(result.state)} exitCode=${result.exitCode}`,
    `message=${redact(result.message)}`,
    `executionMode=${redact(result.executionMode)}`,
    ...(result.stageId === undefined ? [] : [`stageId=${redact(result.stageId)}`]),
    `records=${result.records.length}`,
    ...result.records.map((item) => (
      `record: stageId=${redact(item.stageId)} packageName=${redact(item.packageName)} `
      + `packageVersion=${redact(item.packageVersion)}${item.status === undefined ? '' : ` status=${redact(item.status)}`}`
    )),
    ...(result.download === undefined ? [] : [
      `download: packageName=${redact(result.download.packageName)} packageVersion=${redact(result.download.packageVersion)} `
      + `filename=${redact(result.download.filename)}`
      + `${result.download.size === undefined ? '' : ` size=${result.download.size}`}`
      + `${result.download.integrity === undefined ? '' : ` integrity=${redact(result.download.integrity)}`}`
      + `${result.download.shasum === undefined ? '' : ` shasum=${redact(result.download.shasum)}`}`
      + `${result.download.entryCount === undefined ? '' : ` entryCount=${result.download.entryCount}`}`
    ]),
    ...(record === undefined ? [] : [
      `approvalRecord: packageName=${redact(record.packageName)} packageVersion=${redact(record.packageVersion)} `
      + `stageId=${redact(record.stageId)} tarballHash=${redact(record.tarballHash)} `
      + `targetAccount=${redact(record.targetAccount)} manifestHash=${redact(record.manifestHash)}`
    ]),
    `writeAttempts=${result.writeAttempts}`,
    `realWrite=${redact(result.realWrite)}`,
    `manualGate=${redact(result.manualGate)}`,
    `bulkApproval=${redact(result.bulkApproval)}`,
    `note=${redact(result.note)}`,
    ...result.audit.map((item) => `audit: step=${redact(item.step)} detail=${redact(item.detail)}`)
  ];
  return { exitCode: result.exitCode, stdout: `${lines.join('\n')}\n`, stderr: '' };
}

function routeTrust(operation: TrustOperation, context: RouteContext): RouteResult {
  const label = `TRUST ${operation.toUpperCase()}`;
  if (context.trustResult === undefined) {
    const exitCode = context.trustInputsExitCode ?? EXIT_CODES.usageError;
    let prefix: string;
    if (exitCode === EXIT_CODES.policyBlock) {
      prefix = `${label} POLICY BLOCK`;
    } else if (exitCode === EXIT_CODES.userActionRequired) {
      prefix = `${label} NEEDS USER ACTION`;
    } else if (exitCode === EXIT_CODES.operationalFailure) {
      prefix = `${label} OPERATIONAL FAILURE`;
    } else {
      prefix = `${label} USAGE ERROR`;
    }
    return {
      exitCode,
      stdout: '',
      stderr: `${prefix}: ${redact(context.trustInputsError ?? 'no trust request was configured')}\nUse --help for command shapes.\n`
    };
  }
  const result = context.trustResult;
  const verified = result.verified;
  const lines = [
    `${label} RECORDING RESULT: state=${redact(result.state)} exitCode=${result.exitCode}`,
    `message=${redact(result.message)}`,
    `entries=${result.entries.length}`,
    ...result.entries.map((item) => (
      `entry: packageName=${redact(item.packageName)}`
      + `${item.repository === undefined ? '' : ` repository=${redact(item.repository)}`}`
      + `${item.workflow === undefined ? '' : ` workflow=${redact(item.workflow)}`}`
      + `${item.entryId === undefined ? '' : ` entryId=${redact(item.entryId)}`}`
    )),
    ...result.findings.map((finding) => `finding: ${redact(finding)}`),
    `mutationBlocked=${String(result.mutationBlocked)}`,
    ...(result.generatedArguments === undefined ? [] : [
      `generatedArguments=${result.generatedArguments.map((arg) => redact(arg)).join(' ')}`
    ]),
    ...(verified === undefined ? [] : [
      `verified: npmVersion=${redact(verified.npmVersion)} packageExists=${String(verified.packageExists)} `
      + `twoFactorEnabled=${String(verified.twoFactorEnabled)} writePermission=${verified.writePermission} `
      + `repository=${redact(verified.repository)} workflow=${redact(verified.workflow)} `
      + `existingEntryCount=${verified.existingEntryCount} cliTrustSupported=${String(verified.cliTrustSupported)} `
      + `siteTrustSupported=${String(verified.siteTrustSupported)}`
    ]),
    ...(result.deadline === undefined ? [] : [
      `deadline=${redact(result.deadline.text)} (evidence=${redact(result.deadline.evidenceSource)}, npm=${redact(result.deadline.npmVersion)})`
    ]),
    `writeAttempts=${result.writeAttempts}`,
    `realWrite=${redact(result.realWrite)}`,
    `manualGate=${redact(result.manualGate)}`,
    `note=${redact(result.note)}`
  ];
  return { exitCode: result.exitCode, stdout: `${lines.join('\n')}\n`, stderr: '' };
}

/**
 * C-13 workflow route. The edge builds the request, runs the pure generator and
 * its static checker, and precomputes a redacted report; this module only
 * renders it. No process, fs write, network, or Actions boundary is reachable.
 */
function routeWorkflow(context: RouteContext): RouteResult {
  if (context.workflowResult === undefined) {
    const exitCode = context.workflowInputsExitCode ?? EXIT_CODES.usageError;
    const prefix = exitCode === EXIT_CODES.policyBlock
      ? 'WORKFLOW POLICY BLOCK'
      : 'WORKFLOW USAGE ERROR';
    return {
      exitCode,
      stdout: '',
      stderr: `${prefix}: ${redact(context.workflowInputsError ?? 'no workflow generation request was configured')}\nUse --help for command shapes.\n`
    };
  }
  const result = context.workflowResult;
  const gate = result.realOidcPublishGate;
  const lines = [
    `WORKFLOW GENERATE RESULT: state=${redact(result.state)} exitCode=${result.exitCode}`,
    `message=${redact(result.message)}`,
    `packageName=${redact(result.packageName)}`,
    `registryScope=${redact(result.registryScope)}`,
    `trigger: event=${redact(result.trigger.event)}${result.trigger.branch === undefined ? '' : ` branch=${redact(result.trigger.branch)}`}`,
    `reviewedActions=${result.reviewedActions.length}`,
    ...result.reviewedActions.map((entry) => (
      `reviewedAction: action=${redact(entry.action)} sha=${redact(entry.sha)}`
    )),
    `runner=${redact(result.runner)}`,
    `permissions: contents=${redact(result.permissions.contents)} id-token=${redact(result.permissions['id-token'])}`,
    `oidcMode=${redact(result.oidcMode)}`,
    `publishCommand=${redact(result.publishCommand)}`,
    `persistentWriteToken=${String(result.persistentWriteToken)}`,
    `policyChecks=${result.checks.length}`,
    ...result.checks.map((item) => (
      `check: id=${redact(item.id)} field=${redact(item.field)} status=${redact(item.status)}`
    )),
    `realOidcPublishGate: status=${redact(gate.status)} mode=${redact(gate.mode)} detail=${redact(gate.detail)}`,
    `realWrite=${redact(result.realWrite)}`,
    `manualGate=${redact(result.manualGate)}`,
    `note=${redact(result.note)}`,
    ...(result.writeResult === undefined
      ? []
      : [
          '--- bounded workflow write ---',
          `write: state=${redact(result.writeResult.state)} mode=${redact(result.writeResult.mode)} realWrite=${redact(result.writeResult.realWrite)} manualGate=${redact(result.writeResult.manualGate)}`,
          `write: path=${redact(result.writeResult.path)}`,
          `write: message=${redact(result.writeResult.message)}`
        ]),
    '--- generated workflow template (generated-template-only; never executed) ---',
    result.yaml
  ];
  return { exitCode: result.exitCode, stdout: `${lines.join('\n')}\n`, stderr: '' };
}

function findCommand(args: readonly string[]): CommandSpec | undefined {
  return COMMANDS.find((command) => matchPattern(command.pattern, args));
}

function findPartialCommand(args: readonly string[]): CommandSpec | undefined {
  return COMMANDS.find((command) => (
    args.length < command.pattern.length
    && matchPattern(command.pattern.slice(0, args.length), args)
  ));
}

export function routeCommand(args: readonly string[], context: RouteContext = NO_SIDE_EFFECTS): RouteResult {
  const counters = [
    context.childProcessesStarted ?? 0,
    context.browserLaunchesStarted ?? 0,
    context.credentialAccesses ?? 0,
    context.remoteWrites ?? 0
  ];
  if (counters.some((value) => value !== 0)) {
    return {
      exitCode: EXIT_CODES.operationalFailure,
      stdout: '',
      stderr: 'OPERATIONAL FAILURE: T-2 command routing must not perform side effects.\n'
    };
  }

  const sanitizedArgs = args.map((arg) => redact(arg));
  const first = sanitizedArgs[0] ?? '';

  if (first === 'setup' && (sanitizedArgs.length === 1 || sanitizedArgs[1] === '--help' || sanitizedArgs[1] === '-h')) {
    if (sanitizedArgs.length === 1) {
      return {
        exitCode: EXIT_CODES.usageError,
        stdout: '',
        stderr: renderUsageError('MISSING ARGUMENT: setup <json> requires an inline configuration JSON string.')
      };
    }
    return { exitCode: EXIT_CODES.success, stdout: renderHelp(), stderr: '' };
  }

  if (sanitizedArgs.length === 0 || first === '--help' || first === '-h' || first === 'help') {
    return { exitCode: EXIT_CODES.success, stdout: renderHelp(), stderr: '' };
  }

  const helpOptionIndex = sanitizedArgs.findIndex((arg) => arg === '--help' || arg === '-h');
  const commandArgs = helpOptionIndex > 0 ? sanitizedArgs.slice(0, helpOptionIndex) : sanitizedArgs;
  if (helpOptionIndex > 0 && findCommand(commandArgs)) {
    return { exitCode: EXIT_CODES.success, stdout: renderHelp(), stderr: '' };
  }

  // Optional --output is a flag on the canonical scan shape, not a second
  // canonical command: keep the C-1 registry shape unchanged.
  if (first === 'scan' && sanitizedArgs.length === 2 && ['--help', '-h'].includes(sanitizedArgs[1] ?? '')) {
    return { exitCode: EXIT_CODES.success, stdout: renderHelp(), stderr: '' };
  }
  if (first === 'scan' && sanitizedArgs.length === 4 && sanitizedArgs[2] === '--output') {
    return routeScan(context);
  }

  // `publish <shape> --help` is help, not a package directory named --help.
  if (first === 'publish' && sanitizedArgs.length === 3 && ['--help', '-h'].includes(sanitizedArgs[2] ?? '')) {
    return { exitCode: EXIT_CODES.success, stdout: renderHelp(), stderr: '' };
  }

  // `stage <op> --help` (and the hidden aliases) is help, not a Stage ID.
  if (first === 'stage' && sanitizedArgs.length === 3 && ['--help', '-h'].includes(sanitizedArgs[2] ?? '')) {
    return { exitCode: EXIT_CODES.success, stdout: renderHelp(), stderr: '' };
  }
  if (['inspect', 'approve', 'reject'].includes(first)
    && sanitizedArgs.length === 2
    && ['--help', '-h'].includes(sanitizedArgs[1] ?? '')) {
    return { exitCode: EXIT_CODES.success, stdout: renderHelp(), stderr: '' };
  }

  // `trust <op> --help` (and the hidden bare aliases) is help, not a package name.
  if (first === 'trust'
    && sanitizedArgs.length === 3
    && ['apply', 'list', 'verify', 'revoke'].includes(sanitizedArgs[1] ?? '')
    && ['--help', '-h'].includes(sanitizedArgs[2] ?? '')) {
    return { exitCode: EXIT_CODES.success, stdout: renderHelp(), stderr: '' };
  }
  if (['list', 'revoke'].includes(first)
    && sanitizedArgs.length === 2
    && ['--help', '-h'].includes(sanitizedArgs[1] ?? '')) {
    return { exitCode: EXIT_CODES.success, stdout: renderHelp(), stderr: '' };
  }

  // `setup` accepts exactly one inline JSON argument. Extra arguments are a usage
  // error (consistent with `doctor extra`) rather than an unknown command, and the
  // path stays side-effect free without echoing the payload.
  if (first === 'setup' && commandArgs.length > 2 && findCommand(commandArgs) === undefined) {
    return {
      exitCode: EXIT_CODES.usageError,
      stdout: '',
      stderr: renderUsageError('UNEXPECTED ARGUMENT: setup accepts exactly one inline JSON argument.')
    };
  }

  if (sanitizedArgs.length === 2 && sanitizedArgs[0] === 'verify' && sanitizedArgs[1] === '--batch') {
    return {
      exitCode: EXIT_CODES.usageError,
      stdout: '',
      stderr: renderUsageError('MISSING ARGUMENT: verify --batch <id> requires more arguments.')
    };
  }

  const matched = findCommand(sanitizedArgs);
  if (matched) {
    if (matched.name === 'setup') {
      const rawArgs = helpOptionIndex > 0 ? args.slice(0, helpOptionIndex) : args;
      return routeSetup(rawArgs, context);
    }
    if (matched.name === 'config validate') {
      return routeConfigValidation(context);
    }
    if (matched.name === 'exec -- <npm args>') {
      return routeExec(context);
    }
    if (matched.name === 'auth list') {
      return routeAuthList(context);
    }
    if (matched.name === 'auth test') {
      return routeAuthTest(context);
    }
    if (matched.name === 'auth keepass-read') {
      return routeKeepassRead(context);
    }
    if (matched.name === 'auth passkey') {
      return routeAuthPasskey(context);
    }
    if (matched.name === 'auth challenge -- <npm args...>') {
      return routeAuthChallenge(context);
    }
    if (matched.name === 'doctor' && context.doctorInputs !== undefined) {
      return runDoctor(context.doctorInputs);
    }
    if (matched.name === 'scan <dir>') {
      return routeScan(context);
    }
    if (matched.name === 'batch plan <manifest>') {
      return routeBatchPlan(context);
    }
    if (matched.name === 'batch run') {
      return routeBatchRun(context);
    }
    if (matched.name === 'resume <id>') {
      return routeResume(context);
    }
    if (matched.name === 'cancel <id>') {
      return routeCancel(context);
    }
    if (matched.name === 'publish bootstrap') {
      return routePublishBootstrap(context);
    }
    if (matched.name === 'publish stage') {
      return routePublishStage(context);
    }
    if (matched.name === 'publish direct') {
      return routePublishDirect(context);
    }
    if (matched.name === 'stage list') {
      return routeStage('list', context);
    }
    if (matched.name === 'stage inspect' || matched.name === 'inspect') {
      return routeStage('inspect', context);
    }
    if (matched.name === 'stage download') {
      return routeStage('download', context);
    }
    if (matched.name === 'stage approve' || matched.name === 'approve') {
      return routeStage('approve', context);
    }
    if (matched.name === 'stage reject' || matched.name === 'reject') {
      return routeStage('reject', context);
    }
    if (matched.name === 'trust list' || matched.name === 'list') {
      return routeTrust('list', context);
    }
    if (matched.name === 'trust verify <package>') {
      return routeTrust('list', context);
    }
    if (matched.name === 'trust apply <package>') {
      return routeTrust('apply', context);
    }
    if (matched.name === 'trust revoke <package>' || matched.name === 'revoke') {
      return routeTrust('revoke', context);
    }
    if (matched.name === 'workflow generate') {
      return routeWorkflow(context);
    }
    if (matched.name === 'status') {
      return routeStatusOverview(context);
    }
    if (matched.name === 'status <runId>') {
      return routeStatusInspection(sanitizedArgs[1] as string, context, 'status');
    }
    if (matched.name === 'verify --batch <id>') {
      return routeStatusInspection(sanitizedArgs[2] as string, context, 'verify');
    }
    if (matched.name === 'verify <runId>') {
      return routeStatusInspection(sanitizedArgs[1] as string, context, 'verify');
    }
    return {
      exitCode: EXIT_CODES.userActionRequired,
      stdout: renderUnsupportedCommand(matched.canonicalName ?? matched.name),
      stderr: ''
    };
  }

  const partial = findPartialCommand(sanitizedArgs);
  if (partial) {
    const expectedUsage = partial.name;
    return {
      exitCode: EXIT_CODES.usageError,
      stdout: '',
      stderr: renderUsageError(`MISSING ARGUMENT: ${expectedUsage} requires more arguments.`)
    };
  }

  const firstToken = findCommand([first]);
  if (firstToken) {
    return {
      exitCode: EXIT_CODES.usageError,
      stdout: '',
      stderr: renderUsageError(`UNEXPECTED ARGUMENT: ${firstToken.name} does not accept this argument shape.`)
    };
  }

  return {
    exitCode: EXIT_CODES.usageError,
    stdout: '',
    stderr: renderUnknownCommand(first)
  };
}
