/**
 * Client-side persistence for AddServerWizard progress drafts and short-lived
 * enrollment token state so closing the wizard mid-setup lets the user click
 * "Continue setup" and resume right where they left off.
 */

import { normalizeWizardStep, type ServerSetupDraft } from '../shared/addServerWizardLogic';
import type { AgentEnrollResponse } from '../store/useReconStore';

const DRAFT_STORAGE_PREFIX = 'reconflow.serverSetupDrafts.v1.';
const ENROLL_SESSION_PREFIX = 'reconflow.agentEnrollCache.v1.';

function draftKey(workspaceId: string | null | undefined): string {
  return `${DRAFT_STORAGE_PREFIX}${workspaceId || 'default'}`;
}

export function loadServerSetupDrafts(
  workspaceId: string | null | undefined,
): Record<string, ServerSetupDraft> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(draftKey(workspaceId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const rawMap = parsed as Record<string, ServerSetupDraft>;
    const normalized: Record<string, ServerSetupDraft> = {};
    for (const [id, item] of Object.entries(rawMap)) {
      if (!item || typeof item !== 'object') continue;
      normalized[id] = {
        ...item,
        schemaVersion: 2,
        step: normalizeWizardStep(Number(item.step), item.schemaVersion),
      };
    }
    return normalized;
  } catch {
    return {};
  }
}

export function saveServerSetupDraft(
  workspaceId: string | null | undefined,
  draft: ServerSetupDraft,
): void {
  if (typeof window === 'undefined' || !draft.serverId) return;
  try {
    const all = loadServerSetupDrafts(workspaceId);
    all[draft.serverId] = {
      ...draft,
      schemaVersion: 2,
      step: normalizeWizardStep(Number(draft.step), draft.schemaVersion ?? 2),
      updatedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(draftKey(workspaceId), JSON.stringify(all));
  } catch {
    // Ignore restricted storage environments
  }
}

export function markServerSetupCompleted(
  workspaceId: string | null | undefined,
  serverId: string,
): void {
  if (typeof window === 'undefined' || !serverId) return;
  try {
    const all = loadServerSetupDrafts(workspaceId);
    const existing = all[serverId];
    if (existing) {
      all[serverId] = {
        ...existing,
        schemaVersion: 2,
        step: 6,
        completed: true,
        updatedAt: new Date().toISOString(),
      };
    } else {
      all[serverId] = {
        schemaVersion: 2,
        serverId,
        serverName: '',
        step: 6,
        completed: true,
        agentMode: 'recon-only',
        preflightSkipped: false,
        permissionsConfirmed: true,
        installCommandCopied: true,
        connectionTestPassed: true,
        connectionTestSkipped: false,
        customServerUrl: null,
        updatedAt: new Date().toISOString(),
      };
    }
    window.localStorage.setItem(draftKey(workspaceId), JSON.stringify(all));
    clearCachedEnrollResponse(serverId);
  } catch {
    // Ignore storage errors
  }
}

export function removeServerSetupDraft(
  workspaceId: string | null | undefined,
  serverId: string,
): void {
  if (typeof window === 'undefined' || !serverId) return;
  try {
    const all = loadServerSetupDrafts(workspaceId);
    if (serverId in all) {
      delete all[serverId];
      window.localStorage.setItem(draftKey(workspaceId), JSON.stringify(all));
    }
    clearCachedEnrollResponse(serverId);
  } catch {
    // Ignore storage errors
  }
}

export function saveCachedEnrollResponse(serverId: string, enroll: AgentEnrollResponse): void {
  if (typeof window === 'undefined' || !serverId) return;
  try {
    window.sessionStorage.setItem(`${ENROLL_SESSION_PREFIX}${serverId}`, JSON.stringify(enroll));
  } catch {
    // Ignore storage errors
  }
}

export function loadCachedEnrollResponse(serverId: string): AgentEnrollResponse | null {
  if (typeof window === 'undefined' || !serverId) return null;
  try {
    const raw = window.sessionStorage.getItem(`${ENROLL_SESSION_PREFIX}${serverId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AgentEnrollResponse;
    if (!parsed?.enrollToken || !parsed?.enrollTokenExpiresAt) return null;
    const exp = Date.parse(parsed.enrollTokenExpiresAt);
    if (!Number.isFinite(exp) || exp <= Date.now() + 5_000) {
      clearCachedEnrollResponse(serverId);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearCachedEnrollResponse(serverId: string): void {
  if (typeof window === 'undefined' || !serverId) return;
  try {
    window.sessionStorage.removeItem(`${ENROLL_SESSION_PREFIX}${serverId}`);
  } catch {
    // Ignore storage errors
  }
}
