/**
 * Pure semver comparison helpers used by DAG validation, NodeInspector, ServersView,
 * and server-side run-time preflight checks.
 */

const SEMVER_RE = /v?(\d+)\.(\d+)(?:\.(\d+))?/i;

export function parseSemverTuple(raw: string | null | undefined): [number, number, number] | null {
  if (!raw || typeof raw !== 'string') return null;
  const match = raw.match(SEMVER_RE);
  if (!match) return null;
  return [
    Number.parseInt(match[1]!, 10),
    Number.parseInt(match[2]!, 10),
    match[3] ? Number.parseInt(match[3], 10) : 0,
  ];
}

/**
 * Returns -1 if a < b, 0 if equal, 1 if a > b, or null if either cannot be parsed as semver.
 */
export function compareSemver(a: string | null | undefined, b: string | null | undefined): -1 | 0 | 1 | null {
  const ta = parseSemverTuple(a);
  const tb = parseSemverTuple(b);
  if (!ta || !tb) return null;
  for (let i = 0; i < 3; i += 1) {
    if (ta[i]! < tb[i]!) return -1;
    if (ta[i]! > tb[i]!) return 1;
  }
  return 0;
}

export function isVersionBelowMin(
  installedVersion: string | null | undefined,
  minVersion: string | null | undefined,
): boolean {
  if (!minVersion) return false;
  const cmp = compareSemver(installedVersion, minVersion);
  return cmp === -1;
}
