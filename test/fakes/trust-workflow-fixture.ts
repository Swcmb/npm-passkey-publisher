// SPDX-License-Identifier: GPL-3.0-or-later

import type { TrustDeadlineEvidence } from '../../src/trust-evidence.js';
import type { TrustEntry } from '../../src/trust-boundaries.js';

/** Shared T-14 trust-workflow fixture constants and evidence records. */

export const TRUST_NPM_VERSION = '11.19.1';
export const TRUST_PACKAGE = 'example-pkg';
export const TRUST_ACCOUNT = 'publisher-account';
export const TRUST_REPOSITORY = 'example-org/example-repo';
export const TRUST_WORKFLOW = 'release.yml';

export const TRUST_ENTRY: TrustEntry = {
  packageName: TRUST_PACKAGE,
  repository: TRUST_REPOSITORY,
  workflow: TRUST_WORKFLOW,
  entryId: 'trust-fake-1'
};

/**
 * Hypothetical VERIFIED deadline evidence record used ONLY to prove the gate
 * mechanism works. The deadline text itself models what an OFFICIAL, currently
 * verified source would state; collecting real evidence is a MANUAL gate
 * (current official npm policy/source verification) and stays PENDING.
 */
export const TRUST_DEADLINE_EVIDENCE: TrustDeadlineEvidence = {
  npmVersion: TRUST_NPM_VERSION,
  evidenceSource: '(npm 11.19.1 docs) https://docs.npmjs.com/trusted-publishers',
  testRecord: 'authorized isolated test: official policy page verified at collection time stating the first-success window',
  deadlinePolicyProven: true,
  verifiedDeadlineText: 'first-success window exactly as stated by the verified official source'
};

/** Same record with the policy NOT proven: must always be rejected. */
export const TRUST_UNPROVEN_DEADLINE_EVIDENCE: TrustDeadlineEvidence = {
  ...TRUST_DEADLINE_EVIDENCE,
  deadlinePolicyProven: false
};
