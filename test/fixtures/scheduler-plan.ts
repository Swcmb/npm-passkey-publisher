// SPDX-License-Identifier: GPL-3.0-or-later
import { MANIFEST_SCHEMA_VERSION, planManifest, type Manifest, type ManifestOperation, type ManifestPlan } from '../../src/manifest.js';
import type { NpmCommandCatalogEntry, NpmCommandFamily, NpmCommandRiskClass, NpmCommandAuthRequirement } from '../../src/npm-exec.js';

export interface SchedulerTestCatalogEntrySpec {
  id: string;
  family: NpmCommandFamily;
  riskClass: NpmCommandRiskClass;
  auth?: NpmCommandAuthRequirement;
  status?: 'supported' | 'unsupported';
}

export function makeCatalogEntry(spec: SchedulerTestCatalogEntrySpec): NpmCommandCatalogEntry {
  return {
    id: spec.id,
    family: spec.family,
    status: spec.status ?? 'supported',
    shapes: [['<test-shape>']],
    auth: spec.auth ?? 'native-session',
    riskClass: spec.riskClass,
    batchable: false,
    oidcEligible: spec.auth === 'native-oidc',
    upstreamSourceRef: 'test catalog (not an npm CLI docs reference)',
    contractTestStatus: 'not-applicable-unsupported'
  };
}

export const TEST_SCHEDULER_CATALOG: readonly NpmCommandCatalogEntry[] = Object.freeze([
  makeCatalogEntry({ id: 'test-view', family: 'registry-reads', riskClass: 'read-only', auth: 'none' }),
  makeCatalogEntry({ id: 'test-publish', family: 'package', riskClass: 'destructive' }),
  makeCatalogEntry({ id: 'test-trust-apply', family: 'trust', riskClass: 'state-changing', auth: 'native-oidc' })
]);

export function buildTestManifest(operations: readonly ManifestOperation[], overrides: Partial<Manifest> = {}): Manifest {
  return {
    manifestVersion: MANIFEST_SCHEMA_VERSION,
    batchId: 'batch-scheduler-test',
    registry: { url: 'https://registry.npmjs.org', account: 'test-account' },
    packages: [{ path: 'packages/demo', identity: { name: 'demo-pkg', version: '1.0.0' } }],
    operations: [...operations],
    modes: {},
    review: {
      requestedBy: 'tester',
      reviewedBy: 'reviewer',
      summary: 'scheduler test batch',
      confirmedAt: '2026-01-01T00:00:00.000Z'
    },
    ...overrides
  };
}

export interface TestOperationSpec {
  id: string;
  catalogId: string;
  package?: string;
  dependsOn?: readonly string[];
}

export function planTestBatch(
  operations: readonly TestOperationSpec[],
  options: { overrides?: Partial<Manifest>; catalog?: readonly NpmCommandCatalogEntry[] } = {}
): ManifestPlan {
  const catalog = options.catalog ?? TEST_SCHEDULER_CATALOG;
  const manifestOperations: ManifestOperation[] = operations.map((operation) => ({
    id: operation.id,
    catalogId: operation.catalogId,
    ...(operation.package === undefined ? {} : { package: operation.package }),
    ...(operation.dependsOn === undefined ? {} : { dependsOn: [...operation.dependsOn] }),
    status: catalog.find((entry) => entry.id === operation.catalogId)?.status === 'unsupported'
      ? ('planned' as const)
      : ('supported' as const)
  }));
  const result = planManifest({
    manifest: buildTestManifest(manifestOperations, options.overrides),
    catalog
  });
  if (!result.ok) {
    throw new Error(`test batch plan failed: ${result.error}`);
  }
  return result;
}
