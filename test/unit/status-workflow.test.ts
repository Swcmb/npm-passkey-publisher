// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { runStatus, verifyRun, type WorkflowOutcomeRecord } from '../../src/status-workflow.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { containsSecret } from '../../src/redact.js';
import {
  FakeStatusClock,
  FakeStatusReadModel,
  createStrictVerifyGate
} from '../fakes/strict-status-boundaries.js';
import { TEST_SENTINELS } from '../fakes/strict-keepass-cli.js';

function seededModel(): FakeStatusReadModel {
  const model = new FakeStatusReadModel();
  model.addRun({ runId: 'run-abc123', batchId: 'batch-1', status: 'completed' });
  model.addOperation({
    runId: 'run-abc123',
    operationId: 'op-publish',
    catalogId: 'publish direct',
    packageName: '@scope/pkg',
    riskClass: 'state-changing',
    state: 'SUCCEEDED',
    stateNote: 'published and verified',
    expectedDigest: 'sha256:' + 'b'.repeat(64),
    attempts: 1
  });
  model.addTransition('run-abc123', 'op-publish', {
    from: 'DISCOVERED', to: 'PREFLIGHT_OK', at: '2026-01-01T00:01:30.000Z'
  });
  model.addTransition('run-abc123', 'op-publish', {
    from: 'PREFLIGHT_OK', to: 'EXECUTING', at: '2026-01-01T00:01:40.000Z'
  });
  model.addTransition('run-abc123', 'op-publish', {
    from: 'EXECUTING', to: 'VERIFYING', note: 'digest matches approved value', at: '2026-01-01T00:01:50.000Z'
  });
  model.addTransition('run-abc123', 'op-publish', {
    from: 'VERIFYING', to: 'SUCCEEDED', note: 'published and verified', at: '2026-01-01T00:02:00.000Z'
  });
  return model;
}

test('runStatus reports unknown runs as a usage error (exit 2)', () => {
  const result = runStatus('run-missing', {
    readModel: new FakeStatusReadModel(),
    clock: new FakeStatusClock()
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.exitCode, EXIT_CODES.usageError);
    assert.match(result.error, /unknown run run-missing/);
  }
});

test('runStatus aggregates run identity, operations, transitions in seq order, and local evidence', () => {
  const result = runStatus('run-abc123', {
    readModel: seededModel(),
    clock: new FakeStatusClock()
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const { report, output, exitCode } = result;
  assert.equal(exitCode, EXIT_CODES.success);
  assert.equal(report.runId, 'run-abc123');
  assert.equal(report.batchId, 'batch-1');
  assert.equal(report.manifestHash, 'sha256:' + 'a'.repeat(64));
  assert.equal(report.runStatus, 'completed');
  assert.equal(report.evidenceSource, 'local');
  assert.ok(report.generatedAt.length > 0);
  assert.equal(report.operations.length, 1);
  const operation = report.operations[0];
  assert.ok(operation !== undefined);
  assert.equal(operation.operationId, 'op-publish');
  assert.equal(operation.state, 'SUCCEEDED');
  assert.equal(operation.evidence.source, 'local');
  assert.equal(operation.evidence.at, '2026-01-01T00:02:00.000Z');
  assert.deepEqual(
    operation.transitions.map((transition) => `${transition.from}->${transition.to}`),
    ['DISCOVERED->PREFLIGHT_OK', 'PREFLIGHT_OK->EXECUTING', 'EXECUTING->VERIFYING', 'VERIFYING->SUCCEEDED']
  );
  assert.deepEqual(
    operation.transitions.map((transition) => transition.seq),
    [0, 1, 2, 3]
  );
  assert.match(output, /run=run-abc123/);
  assert.match(output, /manifestHash=sha256:/);
  assert.match(output, /operation op-publish state=SUCCEEDED/);
  assert.match(output, /evidence=local@2026-01-01T00:02:00\.000Z/);
});

test('runStatus derives postcondition provenance from persisted state only', () => {
  const model = new FakeStatusReadModel();
  model.addRun({ runId: 'run-deriv' });
  model.addOperation({
    runId: 'run-deriv', operationId: 'op-observed', catalogId: 'publish direct', packageName: 'p',
    state: 'SUCCEEDED', expectedDigest: 'sha256:' + '1'.repeat(64), reconcileVerdict: 'applied-verified'
  });
  model.addOperation({
    runId: 'run-deriv', operationId: 'op-unverified', catalogId: 'publish direct', packageName: 'p',
    state: 'SUCCEEDED', expectedDigest: 'sha256:' + '2'.repeat(64)
  });
  model.addOperation({
    runId: 'run-deriv', operationId: 'op-unknown', catalogId: 'publish direct', packageName: 'p',
    state: 'UNKNOWN_OUTCOME'
  });
  model.addOperation({
    runId: 'run-deriv', operationId: 'op-mismatch', catalogId: 'publish direct', packageName: 'p',
    state: 'POSTCONDITION_MISMATCH'
  });
  model.addOperation({
    runId: 'run-deriv', operationId: 'op-nodigest', catalogId: 'publish direct', packageName: 'p',
    state: 'SUCCEEDED'
  });
  const result = runStatus('run-deriv', { readModel: model, clock: new FakeStatusClock() });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const byId = new Map(result.report.operations.map((operation) => [operation.operationId, operation]));
  assert.equal(byId.get('op-observed')?.postcondition, 'observed-verified');
  assert.equal(byId.get('op-unverified')?.postcondition, 'unverified');
  assert.equal(byId.get('op-unknown')?.postcondition, 'unresolved');
  assert.equal(byId.get('op-mismatch')?.postcondition, 'mismatch');
  assert.equal(byId.get('op-nodigest')?.postcondition, 'not-required');
});

test('runStatus merges injected stage/trust/oidc workflow outcomes for the same run only', () => {
  const outcomes: WorkflowOutcomeRecord[] = [
    {
      runId: 'run-abc123', workflow: 'stage', operationId: 'op-publish',
      state: 'SUCCEEDED', message: 'stage publish completed', evidenceSource: 'mock',
      at: '2026-01-01T00:03:00.000Z'
    },
    {
      runId: 'run-other', workflow: 'trust', state: 'VERIFIED', evidenceSource: 'mock',
      at: '2026-01-01T00:03:00.000Z'
    }
  ];
  const result = runStatus('run-abc123', {
    readModel: seededModel(), clock: new FakeStatusClock(), workflowOutcomes: outcomes
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.report.workflowOutcomes.length, 1);
  const outcome = result.report.workflowOutcomes[0];
  assert.ok(outcome !== undefined);
  assert.equal(outcome.workflow, 'stage');
  assert.equal(outcome.evidenceSource, 'mock');
});

test('verifyRun labels a confirmed digest match VERIFIED with the declared gate evidence source', () => {
  const { gate, calls } = createStrictVerifyGate({ evidenceSource: 'mock' });
  const result = verifyRun('run-abc123', {
    readModel: seededModel(), clock: new FakeStatusClock(), gate
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const { report, exitCode } = result;
  assert.equal(exitCode, EXIT_CODES.success);
  assert.equal(report.overall, 'VERIFIED');
  assert.equal(report.gateEvidenceSource, 'mock');
  assert.equal(report.realGateObserved, false);
  assert.equal(report.realGateStatus, 'pending');
  assert.equal(report.checks.length, 1);
  const check = report.checks[0];
  assert.ok(check !== undefined);
  assert.equal(check.check, 'VERIFIED');
  assert.equal(check.evidenceSource, 'mock');
  assert.equal(check.observedDigest, 'sha256:' + 'b'.repeat(64));
  assert.equal(check.observedDigestProvenance, 'approved-fallback');
  assert.equal(check.approvedDigest, 'sha256:' + 'b'.repeat(64));
  assert.equal(calls.length, 1);
  const gateCall = calls[0];
  assert.ok(gateCall !== undefined);
  assert.equal(gateCall.packageName, '@scope/pkg');
  assert.match(result.output, /overall=VERIFIED/);
  assert.match(result.output, /check op-publish check=VERIFIED evidence=mock@/);
});

test('verifyRun reports a confirmed digest mismatch as POSTCONDITION_MISMATCH with exit 3 and quarantine', () => {
  const { gate } = createStrictVerifyGate({
    verdicts: { 'op-publish': { applied: true, digestMatch: false, observedDigest: 'sha256:' + 'c'.repeat(64) } }
  });
  const result = verifyRun('run-abc123', {
    readModel: seededModel(), clock: new FakeStatusClock(), gate
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.exitCode, EXIT_CODES.policyBlock);
  assert.equal(result.report.overall, 'POSTCONDITION_MISMATCH');
  assert.equal(result.report.quarantined, true);
  const mismatchCheck = result.report.checks[0];
  assert.ok(mismatchCheck !== undefined);
  assert.match(mismatchCheck.message, /user-directed remediation/);
  assert.equal(mismatchCheck.observedDigestProvenance, 'gate-observed');
  assert.equal(mismatchCheck.approvedDigest, 'sha256:' + 'b'.repeat(64));
  assert.match(result.output, /overall=POSTCONDITION_MISMATCH/);
  assert.match(result.output, /quarantined=true/);
});

test('verifyRun keeps an unavailable read-back at UNKNOWN_OUTCOME (exit 4), never success', () => {
  const { gate } = createStrictVerifyGate({ unavailable: ['op-publish'] });
  const result = verifyRun('run-abc123', {
    readModel: seededModel(), clock: new FakeStatusClock(), gate
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(result.report.overall, 'UNKNOWN_OUTCOME');
  const unknownCheck = result.report.checks[0];
  assert.ok(unknownCheck !== undefined);
  assert.equal(unknownCheck.check, 'UNKNOWN_OUTCOME');
  assert.match(unknownCheck.message, /reconcile before any retry/);
});

test('verifyRun keeps a succeeded write without an approved digest at PENDING, not passed', () => {
  const model = new FakeStatusReadModel();
  model.addRun({ runId: 'run-nodigest', status: 'completed' });
  model.addOperation({
    runId: 'run-nodigest', operationId: 'op-publish', catalogId: 'publish direct',
    packageName: 'p', state: 'SUCCEEDED'
  });
  const { gate } = createStrictVerifyGate();
  const result = verifyRun('run-nodigest', { readModel: model, clock: new FakeStatusClock(), gate });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
  assert.equal(result.report.overall, 'PENDING');
  const pendingCheck = result.report.checks[0];
  assert.ok(pendingCheck !== undefined);
  assert.equal(pendingCheck.check, 'PENDING');
  assert.match(pendingCheck.message, /no approved digest/);
});

test('verifyRun marks read-only and skipped/policy-blocked operations NOT_REQUIRED and failed writes FAILED', () => {
  const model = new FakeStatusReadModel();
  model.addRun({ runId: 'run-mixed', status: 'failed' });
  model.addOperation({
    runId: 'run-mixed', operationId: 'op-read', catalogId: 'profile', riskClass: 'read-only',
    packageName: 'p', state: 'SUCCEEDED'
  });
  model.addOperation({
    runId: 'run-mixed', operationId: 'op-skipped', catalogId: 'publish direct', packageName: 'p',
    state: 'SKIPPED'
  });
  model.addOperation({
    runId: 'run-mixed', operationId: 'op-blocked', catalogId: 'publish direct', packageName: 'p',
    state: 'BLOCKED_BY_POLICY'
  });
  model.addOperation({
    runId: 'run-mixed', operationId: 'op-failed', catalogId: 'publish direct', packageName: 'p',
    state: 'FAILED'
  });
  const { gate } = createStrictVerifyGate();
  const result = verifyRun('run-mixed', { readModel: model, clock: new FakeStatusClock(), gate });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const byId = new Map(result.report.checks.map((check) => [check.operationId, check]));
  assert.equal(byId.get('op-read')?.check, 'NOT_REQUIRED');
  assert.equal(byId.get('op-skipped')?.check, 'NOT_REQUIRED');
  assert.equal(byId.get('op-blocked')?.check, 'NOT_REQUIRED');
  assert.equal(byId.get('op-failed')?.check, 'NOT_REQUIRED');
  assert.equal(result.report.overall, 'FAILED');
  assert.equal(result.exitCode, EXIT_CODES.operationalFailure);
});

test('verifyRun with a real gate that is unavailable reports UNKNOWN_OUTCOME and real gate stays pending', () => {
  const { gate } = createStrictVerifyGate({ evidenceSource: 'real', unavailable: ['op-publish'] });
  const result = verifyRun('run-abc123', {
    readModel: seededModel(), clock: new FakeStatusClock(), gate
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const realCheck = result.report.checks[0];
  assert.ok(realCheck !== undefined);
  assert.equal(realCheck.check, 'UNKNOWN_OUTCOME');
  assert.equal(realCheck.evidenceSource, 'real');
  assert.equal(result.report.realGateStatus, 'pending');  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
});

test('verifyRun with no gate connected reports PENDING for digest checks and never success', () => {
  const result = verifyRun('run-abc123', { readModel: seededModel(), clock: new FakeStatusClock() });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.report.overall, 'PENDING');
  assert.equal(result.report.gateEvidenceSource, 'none');
  const pendingGateCheck = result.report.checks[0];
  assert.ok(pendingGateCheck !== undefined);
  assert.equal(pendingGateCheck.check, 'PENDING');
  assert.equal(result.exitCode, EXIT_CODES.userActionRequired);
});

test('verifyRun on an unknown run is a usage error', () => {
  const { gate } = createStrictVerifyGate();
  const result = verifyRun('run-missing', {
    readModel: new FakeStatusReadModel(), clock: new FakeStatusClock(), gate
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.exitCode, EXIT_CODES.usageError);
});

test('debug mode adds the full transition history to the output without weakening redaction', () => {
  const model = seededModel();
  model.addTransition('run-abc123', 'op-publish', {
    from: 'EXECUTING', to: 'VERIFYING',
    note: `assertion material ghp_debugsentinel123456 kept out`,
    at: '2026-01-01T00:01:55.000Z'
  });
  const base = runStatus('run-abc123', { readModel: model, clock: new FakeStatusClock(), debug: false });
  const debug = runStatus('run-abc123', { readModel: model, clock: new FakeStatusClock(), debug: true });
  assert.equal(base.ok, true);
  assert.equal(debug.ok, true);
  if (!base.ok || !debug.ok) return;
  assert.ok(!base.output.includes('transition 4'));
  assert.match(debug.output, /transition 4 EXECUTING->VERIFYING/);
  assert.ok(!debug.output.includes('ghp_debugsentinel123456'), 'sentinel leaked in debug output');
  assert.match(debug.output, /\[REDACTED\]/);
});

test('sentinels are redacted from report fields and output in normal and debug mode', () => {
  const model = new FakeStatusReadModel();
  model.addRun({ runId: 'run-secret' });
  model.addOperation({
    runId: 'run-secret', operationId: 'op-publish', catalogId: 'publish direct',
    packageName: 'p', state: 'SUCCEEDED',
    stateNote: `summary sk-securitysecret0123456789 leaked`
  });
  model.addTransition('run-secret', 'op-publish', {
    from: 'EXECUTING', to: 'SUCCEEDED',
    note: 'github_pat_abcdef123456 leaked in a note',
    at: '2026-01-01T00:02:00.000Z'
  });
  const outcomes: WorkflowOutcomeRecord[] = [{
    runId: 'run-secret', workflow: 'oidc', state: 'SUCCEEDED',
    message: 'oidc exchange AIzaSyD-securitysecret0123456789 done',
    evidenceSource: 'mock', at: '2026-01-01T00:03:00.000Z'
  }];
  for (const debug of [false, true]) {
    const result = runStatus('run-secret', {
      readModel: model, clock: new FakeStatusClock(), workflowOutcomes: outcomes, debug
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    for (const sentinel of Object.values(TEST_SENTINELS)) {
      assert.ok(!result.output.includes(sentinel), `sentinel leaked (debug=${String(debug)})`);
      assert.ok(!JSON.stringify(result.report).includes(sentinel), 'sentinel leaked into structured report');
    }
    assert.match(result.output, /\[REDACTED\]/);
    assert.match(JSON.stringify(result.report), /\[REDACTED\]/);
    assert.equal(containsSecret(result.output), false);
  }
});

test('verify run report redacts sentinel-bearing gate observations and messages', () => {
  const { gate } = createStrictVerifyGate({
    verdicts: {
      'op-publish': {
        applied: true, digestMatch: false,
        observedDigest: `sha256:${'d'.repeat(60)}ghp_leakyfake0001`
      }
    }
  });
  const result = verifyRun('run-abc123', { readModel: seededModel(), clock: new FakeStatusClock(), gate });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  for (const sentinel of Object.values(TEST_SENTINELS)) {
    assert.ok(!result.output.includes(sentinel));
    assert.ok(!JSON.stringify(result.report).includes(sentinel));
  }
  assert.match(result.output, /\[REDACTED\]/);
});

test('verify gate fake is an active legality oracle: sentinel input throws at the boundary', () => {
  const model = new FakeStatusReadModel();
  model.addRun({ runId: 'run-sentinel' });
  model.addOperation({
    runId: 'run-sentinel', operationId: 'op-publish', catalogId: 'publish direct',
    packageName: TEST_SENTINELS.openai, state: 'SUCCEEDED',
    expectedDigest: 'sha256:' + 'e'.repeat(64)
  });
  const { gate } = createStrictVerifyGate();
  const result = verifyRun('run-sentinel', { readModel: model, clock: new FakeStatusClock(), gate });
  // The workflow surfaces the boundary refusal as an UNKNOWN_OUTCOME check (exit 4),
  // and the sentinel never appears in any output.
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.report.overall, 'UNKNOWN_OUTCOME');
  for (const sentinel of Object.values(TEST_SENTINELS)) {
    assert.ok(!result.output.includes(sentinel));
    assert.ok(!JSON.stringify(result.report).includes(sentinel));
  }
});
