/**
 * Sanitizes raw CLI `--version` / `-version` output from recon tools
 * (e.g., ProjectDiscovery's `[\x1b[34mINF\x1b[0m] Current Version: v2.17.0`)
 * into a clean human-readable version string like `v2.17.0`.
 */

// Matches standard CSI / OSC ANSI escape sequences as well as stripped-ESC leftovers like `[34m` / `[0m`
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\x1B(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1B\\))/g;
const LOOSE_SGR_RE = /\[(?:\d{1,3}(?:;\d{1,3})*)m/g;
const PD_PREFIX_RE = /^\[?(?:INF|WRN|ERR|FTL|DBG|VRB)\]?\s*/i;
const CURRENT_VER_RE = /^(?:current\s+version|version)\s*[:=]\s*/i;

export function cleanToolVersion(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  let cleaned = raw
    .replace(ANSI_ESCAPE_RE, '')
    .replace(LOOSE_SGR_RE, '')
    .replace(/\r/g, '')
    .trim();

  if (!cleaned) return null;

  // Strip ProjectDiscovery log prefix like `[INF] Current Version: v2.17.0`
  cleaned = cleaned.replace(PD_PREFIX_RE, '').trim();
  cleaned = cleaned.replace(CURRENT_VER_RE, '').trim();

  // Extract first clean line if multiline
  const firstLine = cleaned.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return firstLine || null;
}

export function formatToolReport(info?: { installed?: boolean; version?: string | null } | null): string {
  if (info?.installed === false) return 'Not installed';
  if (info?.installed !== true) return 'Not reported';
  const version = cleanToolVersion(info.version);
  return version && !/^(installed|unknown)$/i.test(version)
    ? `Installed (${version})`
    : 'Installed (version not reported)';
}

import { classifyToolInstallScope } from './toolInstallPaths';
import type { ToolInstallScope } from './types';

export function sanitizeToolsRecord<
  T extends Record<
    string,
    {
      installed: boolean;
      version: string | null;
      path?: string;
      scope?: ToolInstallScope;
      managedByReconFlow?: boolean;
      installedAt?: string;
      checkedAt: string;
    }
  >,
>(tools: T): T {
  const out: Record<
    string,
    {
      installed: boolean;
      version: string | null;
      path?: string;
      scope?: ToolInstallScope;
      managedByReconFlow?: boolean;
      installedAt?: string;
      checkedAt: string;
    }
  > = {};
  for (const [key, entry] of Object.entries(tools)) {
    if (!entry) continue;
    const scope = entry.scope ?? (entry.path ? classifyToolInstallScope(entry.path) : undefined);
    out[key] = {
      ...entry,
      ...(scope ? { scope } : {}),
      version: entry.version ? (cleanToolVersion(entry.version) ?? entry.version) : null,
    };
  }
  return out as T;
}

