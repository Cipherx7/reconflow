// SPDX-License-Identifier: LicenseRef-ReconFlow-Enterprise
/**
 * ReconFlow Enterprise Extension Pack Entrypoint.
 *
 * Source-visible for review and single-machine development testing.
 * Production use requires a valid paid license (see ee/LICENSE).
 */

import crypto from 'node:crypto';

export interface EnterprisePolicyResult {
  allowed: boolean;
  reason?: string;
}

export function createEnterpriseHooks() {
  return {
    available: true as const,
    edition: 'ee' as const,

    computeAuditChainHash(prevHash: string | null, payloadJson: string): string {
      return crypto
        .createHash('sha256')
        .update(`${prevHash ?? 'GENESIS'}:${payloadJson}`)
        .digest('hex');
    },

    validateEnterprisePolicy(input: {
      subject: { planId: string; status: string };
      workspaceId: string;
      hasAuthorisationRecord: boolean;
      activeNodeCount: number;
      blockedFlagsFound: string[];
    }): EnterprisePolicyResult {
      if (input.blockedFlagsFound.length > 0) {
        return {
          allowed: false,
          reason: `Org policy blocked disallowed flags: ${input.blockedFlagsFound.join(', ')}`,
        };
      }
      if (
        input.activeNodeCount > 0 &&
        !input.hasAuthorisationRecord &&
        (input.subject.planId === 'team' || input.subject.planId === 'enterprise') &&
        (input.subject.status === 'valid' || input.subject.status === 'grace')
      ) {
        return {
          allowed: false,
          reason: 'Engagement authorisation / rules-of-engagement record required before active nodes execute.',
        };
      }
      return { allowed: true };
    },

    evaluateMonitoringDiff(input: { previousItems: string[]; currentItems: string[] }) {
      const prevSet = new Set(input.previousItems);
      const currSet = new Set(input.currentItems);
      const added = input.currentItems.filter((item) => !prevSet.has(item));
      const removed = input.previousItems.filter((item) => !currSet.has(item));
      return { added, removed, changed: added.length > 0 || removed.length > 0 };
    },

    supportsFeature(): boolean {
      return true;
    },
  };
}
