// SPDX-License-Identifier: GPL-3.0-or-later
import {
  createCandidateLedger,
  type FrozenCandidate,
  type PublishPathEvidence
} from '../../src/preflight.js';
import { type PlaceholderConsequenceEvidence } from '../../src/placeholder-evidence.js';
import {
  createStrictFsBoundary,
  createStrictPackBoundary,
  createStrictTarballInspectBoundary,
  type StrictFsBoundary
} from './strict-preflight-boundaries.js';

/** Shared T-13 stage-workflow fixture: a frozen candidate plus evidence records. */

export const NPM_VERSION = '11.19.1';
export const PACKAGE_DIR = '/fixture/pkg';
export const ARTIFACT_DIR = '/fixture/artifacts';
export const PACKAGE_NAME = 'example-pkg';
export const PACKAGE_VERSION = '1.2.3';
export const REGISTRY_URL = 'https://registry.npmjs.org/';
export const ACCOUNT = 'publisher-account';
export const MANIFEST_HASH = `sha256:${'a'.repeat(64)}`;

export const STAGE_EVIDENCE: PublishPathEvidence = {
  npmVersion: NPM_VERSION,
  registryKind: 'official',
  noRepackProven: true,
  registryReadBackProven: true,
  evidenceSource: '(npm 11.19.1 docs) https://docs.npmjs.com/cli/v11/commands/npm-stage',
  testRecord: 'authorized isolated test: npm stage publish consumed the frozen .tgz package-spec byte-identically'
};

/** Stage-only evidence: no-repack proven, Registry read-back NOT proven. */
export const STAGE_ONLY_EVIDENCE: PublishPathEvidence = {
  ...STAGE_EVIDENCE,
  registryReadBackProven: false
};

export const PLACEHOLDER_EVIDENCE: readonly PlaceholderConsequenceEvidence[] = Object.freeze([{
  npmVersion: NPM_VERSION,
  evidenceSource: '(npm 11.19.1 docs) https://docs.npmjs.com/cli/v11/commands/npm-stage',
  testRecord: 'authorized isolated test: first stage publish observed against an isolated throwaway registry',
  // The consequence text comes ONLY from the evidence record; the tool never
  // asserts a placeholder claim of its own (FR-17).
  consequence: 'verified isolated-test consequence recorded in the evidence record; the tool presents it verbatim and never generalizes it',
  publicPlaceholderObserved: false
}]);

export interface FrozenFixture {
  candidate: FrozenCandidate;
  fs: StrictFsBoundary;
}

export function freezeCandidate(): FrozenFixture {
  const fs = createStrictFsBoundary();
  const artifactPath = `${ARTIFACT_DIR}/example-pkg-1.2.3.tgz`;
  const pack = createStrictPackBoundary({
    fsToSeed: fs,
    packFiles: { [artifactPath]: 'fake-tarball-bytes' }
  });
  const inspect = createStrictTarballInspectBoundary({
    defaultEntries: ['package.json', 'index.js']
  });
  const ledger = createCandidateLedger();
  const result = ledger.freeze({
    runId: 'run-fixture',
    packageDir: PACKAGE_DIR,
    packageName: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    artifactDir: ARTIFACT_DIR,
    boundaries: { pack, fs, inspect },
    clock: { now: () => new Date(1_760_000_000_000) }
  });
  if (!result.ok) throw new Error(`fixture freeze failed: ${result.error}`);
  return { candidate: result.candidate, fs };
}
