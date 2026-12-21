// SPDX-License-Identifier: AGPL-3.0-only
/**
 * NARROW FEATURE-GATE BRIDGE TO `ee/`.
 *
 * This is the ONLY file in the entire core repository allowed to reference `ee/`.
 * If the `ee/` directory is deleted, `loadEnterpriseExtensions()` returns `null`
 * cleanly and ReconFlow builds and runs as standalone Community (AGPL-3.0-only).
 */

import type { EntitlementSubject } from './index';
import type { FeatureKey } from './plans.config';

export interface EnterpriseExtensionHooks {
  readonly available: true;
  readonly edition: 'ee';
  /** Optional tamper-evident hash chaining for enterprise audit logs. */
  computeAuditChainHash?(prevHash: string | null, payloadJson: string): string;
  /** Optional enterprise policy validator before active nodes execute. */
  validateEnterprisePolicy?(input: {
    subject: EntitlementSubject;
    workspaceId: string;
    hasAuthorisationRecord: boolean;
    activeNodeCount: number;
    blockedFlagsFound: string[];
  }): { allowed: boolean; reason?: string };
  /** Optional continuous monitoring diff alert hook. */
  evaluateMonitoringDiff?(input: {
    previousItems: string[];
    currentItems: string[];
  }): { added: string[]; removed: string[]; changed: boolean };
  /** Checks whether a feature key is implemented by the loaded ee/ pack. */
  supportsFeature?(featureKey: FeatureKey): boolean;
}

let cachedHooks: EnterpriseExtensionHooks | null | undefined;

export async function loadEnterpriseExtensions(): Promise<EnterpriseExtensionHooks | null> {
  if (cachedHooks !== undefined) return cachedHooks;
  try {
    // Dynamic path computed at runtime so bundlers/tsc never fail when ee/ is deleted.
    const modulePath = '../../ee/' + 'index.ts';
    const mod = (await import(/* @vite-ignore */ modulePath)) as {
      createEnterpriseHooks?: () => EnterpriseExtensionHooks;
    };
    if (typeof mod?.createEnterpriseHooks === 'function') {
      cachedHooks = mod.createEnterpriseHooks();
      return cachedHooks;
    }
  } catch {
    // Expected when ee/ directory is removed for standalone Community build.
  }
  cachedHooks = null;
  return null;
}

export function resetEnterpriseBridgeCache(): void {
  cachedHooks = undefined;
}
