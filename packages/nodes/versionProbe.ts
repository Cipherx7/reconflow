import type { ManifestOption } from './schema';

/**
 * Parses CLI `--help` / `-h` output and extracts every supported flag token
 * (e.g. "-rl", "--rate-limit", "-top-ports", "-etags") for Part B3 version-aware
 * option gating.
 */
export function parseHelpFlags(helpOutput: string): string[] {
  const found = new Set<string>();
  const re = /(?:^|[\s,([])(--?[a-zA-Z0-9][a-zA-Z0-9_-]*)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(helpOutput)) !== null) {
    const flag = match[1];
    if (flag && flag.length >= 2 && flag.length <= 48) {
      found.add(flag);
    }
  }
  return Array.from(found).sort();
}

/**
 * Compares two loose semver strings ("v2.6.6", "3.1.0", "1.22").
 * Returns -1 if a < b, 0 if equal, 1 if a > b, or null if either is unparseable.
 */
export function compareSemver(a: string | null | undefined, b: string | null | undefined): number | null {
  if (!a || !b) return null;
  const parse = (s: string): number[] | null => {
    const m = s.match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
    if (!m) return null;
    return [Number(m[1] ?? 0), Number(m[2] ?? 0), Number(m[3] ?? 0)];
  };
  const va = parse(a);
  const vb = parse(b);
  if (!va || !vb) return null;
  for (let i = 0; i < 3; i++) {
    if (va[i]! < vb[i]!) return -1;
    if (va[i]! > vb[i]!) return 1;
  }
  return 0;
}

export interface OptionSupportCheck {
  supported: boolean;
  reason?: string;
}

/**
 * Checks whether a manifest option is supported by the installed tool binary on
 * a bound server (using detected version + probed `--help` flags).
 */
export function checkOptionSupport(
  option: ManifestOption,
  probe?: { version?: string | null; supportedFlags?: string[] | Set<string> } | null,
): OptionSupportCheck {
  if (!probe) return { supported: true };

  // 1. Check minimum version if both option.minVersion and probe.version are known
  if (option.minVersion && probe.version) {
    const cmp = compareSemver(probe.version, option.minVersion);
    if (cmp !== null && cmp < 0) {
      return {
        supported: false,
        reason: `Requires version >= ${option.minVersion} (server has ${probe.version}). Update the tool to enable "${option.label}".`,
      };
    }
  }

  // 2. Check probed --help flags if present and option declares a CLI flag
  const flagSet =
    probe.supportedFlags instanceof Set
      ? probe.supportedFlags
      : Array.isArray(probe.supportedFlags) && probe.supportedFlags.length > 0
        ? new Set(probe.supportedFlags)
        : null;

  if (flagSet && flagSet.size > 0 && option.flag) {
    const candidates = [option.flag, ...(option.flagAliases ?? [])];
    const hasMatch = candidates.some((f) => flagSet.has(f));
    if (!hasMatch) {
      return {
        supported: false,
        reason: `Flag ${option.flag} is not supported by the installed version${probe.version ? ` (${probe.version})` : ''} on this server.`,
      };
    }
  }

  return { supported: true };
}

/**
 * Strips any option flags that the remote binary does not support so we never
 * pass an unsupported flag that would cause the tool to exit non-zero (Part B3).
 */
export function filterSupportedArgs(
  args: string[],
  supportedFlags?: Set<string> | string[] | null,
): { args: string[]; strippedFlags: string[] } {
  const flagSet =
    supportedFlags instanceof Set
      ? supportedFlags
      : Array.isArray(supportedFlags) && supportedFlags.length > 0
        ? new Set(supportedFlags)
        : null;

  if (!flagSet || flagSet.size === 0) {
    return { args, strippedFlags: [] };
  }

  const kept: string[] = [];
  const strippedFlags: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (token.startsWith('-') && token.length > 1) {
      const baseFlag = token.split('=')[0]!;
      if (!flagSet.has(baseFlag)) {
        strippedFlags.push(baseFlag);
        // Skip following value token if not inline `=` and next token doesn't look like another flag
        if (!token.includes('=') && i + 1 < args.length && !args[i + 1]!.startsWith('-')) {
          i++;
        }
        continue;
      }
    }
    kept.push(token);
  }
  return { args: kept, strippedFlags };
}
