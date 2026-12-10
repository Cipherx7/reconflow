import { z, type ZodType } from 'zod';
import {
  buildSafeCommand,
  isValidAsn,
  isValidDomain,
  isValidIpOrCidr,
  normalizeAndValidateDomain,
  NoActionableTargetsError,
} from '../../src/shared/safeCommand';
import type { FieldDescriptor, ReconItem, SafeCommand } from '../../src/shared/types';
import type { ManifestBuildContext, ManifestOption, NodeManifest } from './schema';
import { filterSupportedArgs } from './versionProbe';

const SHELL_METACHAR_RE = /[;&|`$<>()\n\r\0\\]/;
const SAFE_URL_RE = /^https?:\/\/[a-zA-Z0-9._:/?#@!$&'()*+,;=%~-]+$/;
const SAFE_PORT_SPEC_RE = /^(?:\d{1,5}(?:-\d{1,5})?)(?:,\d{1,5}(?:-\d{1,5})?)*$/;
const SAFE_FILE_REF_RE = /^[a-zA-Z0-9._/~-]+$/;

/**
 * Rejects any shell metacharacter in an argument or option value.
 * All commands in ReconFlow are built strictly as argv arrays (never shell strings).
 */
export function assertNoShellMetacharacters(value: string, fieldName = 'argument'): string {
  if (SHELL_METACHAR_RE.test(value)) {
    throw new Error(`Rejected shell metacharacter in ${fieldName}: "${value.slice(0, 64)}"`);
  }
  return value;
}

/**
 * Strictly validates a domain, IP, CIDR, or ASN token.
 */
export function validateTargetToken(raw: string): string {
  const trimmed = raw.trim();
  assertNoShellMetacharacters(trimmed, 'target');
  if (isValidIpOrCidr(trimmed)) return trimmed;
  if (isValidAsn(trimmed)) return trimmed.toUpperCase();
  return normalizeAndValidateDomain(trimmed);
}

/**
 * Strictly validates an HTTP/HTTPS URL token (rejects javascript:, file:, shell metas).
 */
export function validateUrlToken(raw: string): string {
  const trimmed = raw.trim();
  assertNoShellMetacharacters(trimmed, 'url');
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error(`Invalid URL "${trimmed}": must start with http:// or https://`);
  }
  if (!SAFE_URL_RE.test(trimmed)) {
    throw new Error(`Invalid URL "${trimmed}": contains disallowed characters`);
  }
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Disallowed URL scheme "${parsed.protocol}"`);
  }
  return parsed.toString();
}

/**
 * Strictly validates a port list/range spec (e.g. "80,443,8000-8100").
 */
export function validatePortSpec(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, '');
  if (!trimmed) return '';
  assertNoShellMetacharacters(trimmed, 'ports');
  if (!SAFE_PORT_SPEC_RE.test(trimmed)) {
    throw new Error(`Invalid port specification "${raw}": expected comma-separated ports or ranges (e.g. 80,443,8080-8090)`);
  }
  for (const part of trimmed.split(',')) {
    for (const bound of part.split('-')) {
      const n = Number(bound);
      if (!Number.isInteger(n) || n < 1 || n > 65535) {
        throw new Error(`Port ${bound} out of valid range 1-65535`);
      }
    }
  }
  return trimmed;
}

/**
 * Extracts validated domains from upstream ReconItems.
 */
export function extractValidDomains(items: ReconItem[], toolName: string): string[] {
  const out = new Set<string>();
  for (const item of items) {
    if (item.metadata?.assetClass && item.metadata.assetClass !== 'target_asset') continue;
    const candidates = [item.metadata?.probeableHost, item.value];
    for (const c of candidates) {
      if (!c || typeof c !== 'string') continue;
      if (/^https?:\/\//i.test(c)) {
        try {
          const u = new URL(c);
          if (isValidDomain(u.hostname)) out.add(u.hostname.toLowerCase());
        } catch {
          // ignore malformed URL
        }
      } else if (isValidDomain(c)) {
        out.add(normalizeAndValidateDomain(c).replace(/^\*\./, ''));
      }
    }
  }
  const list = Array.from(out);
  if (list.length === 0) {
    throw new NoActionableTargetsError(toolName, `No valid domain/host targets available for ${toolName}.`);
  }
  return list;
}

/**
 * Extracts validated domains, IPs, or CIDRs from upstream ReconItems.
 */
export function extractValidHostsOrIps(items: ReconItem[], toolName: string): string[] {
  const out = new Set<string>();
  for (const item of items) {
    if (item.metadata?.assetClass && item.metadata.assetClass !== 'target_asset') continue;
    const raw = item.metadata?.probeableHost ?? item.value;
    if (!raw) continue;
    if (isValidIpOrCidr(raw)) {
      out.add(raw.trim());
    } else if (/^https?:\/\//i.test(raw)) {
      try {
        const u = new URL(raw);
        if (isValidDomain(u.hostname) || isValidIpOrCidr(u.hostname)) {
          out.add(u.hostname.toLowerCase());
        }
      } catch {
        // ignore
      }
    } else if (isValidDomain(raw)) {
      out.add(normalizeAndValidateDomain(raw).replace(/^\*\./, ''));
    }
  }
  const list = Array.from(out);
  if (list.length === 0) {
    throw new NoActionableTargetsError(toolName, `No valid host or IP targets available for ${toolName}.`);
  }
  return list;
}

/**
 * Extracts validated HTTP/HTTPS URLs (optionally promoting hostnames to https:// when allowPromote=true).
 */
export function extractValidUrls(items: ReconItem[], toolName: string, allowPromote = true): string[] {
  const out = new Set<string>();
  for (const item of items) {
    if (item.metadata?.assetClass && item.metadata.assetClass !== 'target_asset') continue;
    const raw = item.value?.trim();
    if (!raw) continue;
    if (/^https?:\/\//i.test(raw)) {
      try {
        out.add(validateUrlToken(raw));
      } catch {
        // skip invalid URL
      }
    } else if (allowPromote && isValidDomain(raw)) {
      const host = normalizeAndValidateDomain(raw).replace(/^\*\./, '');
      out.add(`https://${host}`);
    }
  }
  const list = Array.from(out);
  if (list.length === 0) {
    throw new NoActionableTargetsError(toolName, `No valid HTTP/HTTPS URLs available for ${toolName}.`);
  }
  return list;
}

/**
 * Derives a strict Zod config schema directly from a NodeManifest's `options[]`.
 */
export function deriveZodSchemaFromManifest(manifest: NodeManifest): ZodType<Record<string, unknown>> {
  const shape: Record<string, ZodType> = {};
  for (const opt of manifest.options) {
    let fieldSchema: ZodType;
    switch (opt.type) {
      case 'bool':
        fieldSchema = z.boolean().default(Boolean(opt.default));
        break;
      case 'int': {
        let num = z.coerce.number().int();
        if (opt.range) {
          num = num.min(opt.range.min).max(opt.range.max);
        }
        fieldSchema = num.default(Number(opt.default));
        break;
      }
      case 'enum': {
        const vals = opt.allowedValues && opt.allowedValues.length > 0 ? opt.allowedValues : [String(opt.default)];
        fieldSchema = z
          .string()
          .refine((v) => vals.includes(v), { message: `Must be one of: ${vals.join(', ')}` })
          .default(String(opt.default));
        break;
      }
      case 'list': {
        fieldSchema = z
          .union([z.string(), z.array(z.string())])
          .transform((val) => {
            if (Array.isArray(val)) return val.join(',');
            return val;
          })
          .default(Array.isArray(opt.default) ? opt.default.join(',') : String(opt.default));
        break;
      }
      case 'file-ref': {
        fieldSchema = z
          .string()
          .refine((v) => !v.trim() || (!v.includes('..') && SAFE_FILE_REF_RE.test(v.trim())), {
            message: 'File path must contain only safe path characters (no ".." or shell metacharacters)',
          })
          .default(String(opt.default));
        break;
      }
      case 'string':
      default: {
        fieldSchema = z.string().default(String(opt.default));
        break;
      }
    }
    shape[opt.key] = fieldSchema;
  }
  return z.object(shape).passthrough();
}

/**
 * Derives defaultConfig object directly from a NodeManifest's `options[]`.
 */
export function deriveDefaultConfigFromManifest(manifest: NodeManifest): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  for (const opt of manifest.options) {
    defaults[opt.key] = Array.isArray(opt.default) ? [...opt.default] : opt.default;
  }
  return defaults;
}

/**
 * Converts ManifestOption[] into legacy FieldDescriptor[] for full backward compatibility.
 */
export function deriveFieldDescriptorsFromManifest(options: ManifestOption[]): FieldDescriptor[] {
  return options.map((opt) => {
    let type: FieldDescriptor['type'] = 'text';
    if (opt.type === 'bool') type = 'boolean';
    else if (opt.type === 'int') type = 'number';
    else if (opt.type === 'enum') type = 'select';
    else if (opt.codeEditor) type = 'code';
    else if (opt.multiline) type = 'textarea';
    else if (opt.type === 'list') type = 'text';
    return {
      key: opt.key,
      label: opt.label,
      type,
      placeholder: opt.placeholder,
      help: opt.helpText,
      options: opt.allowedValues,
      min: opt.range?.min,
      max: opt.range?.max,
    };
  });
}

/**
 * Generic manifest-driven argv builder (Part B2 + B3).
 * Converts validated manifest options into an argv array, rejects shell metacharacters,
 * strips flags unsupported by the probed remote binary, and injects API keys ONLY via
 * environment variables (never in argv).
 */
export function buildManifestArgsFromOptions(
  manifest: NodeManifest,
  cfg: Record<string, unknown>,
  ctx?: ManifestBuildContext,
): string[] {
  const args: string[] = [];

  for (const opt of manifest.options) {
    if (!opt.flag || opt.flagMode === 'custom') continue;

    // Check option dependency (`requiresOption`)
    if (opt.requiresOption && !cfg[opt.requiresOption]) continue;

    // Check `conflictsWith`
    if (opt.conflictsWith?.some((conflictKey) => Boolean(cfg[conflictKey]))) continue;

    const val = cfg[opt.key];
    if (val === undefined || val === null || val === '') continue;

    if (opt.type === 'bool') {
      if (val === true && opt.flagMode === 'presence') {
        args.push(opt.flag);
      }
      continue;
    }

    if (opt.type === 'int') {
      const n = Number(val);
      if (!Number.isFinite(n)) continue;
      if (opt.range && (n < opt.range.min || n > opt.range.max)) {
        throw new Error(`Option "${opt.label}" value ${n} is outside allowed range ${opt.range.min}..${opt.range.max}`);
      }
      args.push(opt.flag, String(Math.floor(n)));
      continue;
    }

    if (opt.type === 'enum') {
      const str = String(val);
      if (opt.allowedValues && !opt.allowedValues.includes(str)) {
        throw new Error(`Option "${opt.label}" value "${str}" is not in allowed values`);
      }
      assertNoShellMetacharacters(str, opt.label);
      args.push(opt.flag, str);
      continue;
    }

    if (opt.type === 'list') {
      const items = (Array.isArray(val) ? val : String(val).split(','))
        .map((s) => String(s).trim())
        .filter(Boolean);
      if (items.length === 0) continue;
      for (const item of items) {
        assertNoShellMetacharacters(item, opt.label);
      }
      if (opt.flagMode === 'repeat') {
        for (const item of items) {
          args.push(opt.flag, item);
        }
      } else {
        args.push(opt.flag, items.join(','));
      }
      continue;
    }

    const str = String(val).trim();
    if (!str) continue;
    assertNoShellMetacharacters(str, opt.label);
    args.push(opt.flag, str);
  }

  // Strip any flag unsupported by the server's probed version (B3)
  if (ctx?.supportedFlags && ctx.supportedFlags.size > 0) {
    return filterSupportedArgs(args, ctx.supportedFlags).args;
  }
  return args;
}

/**
 * Helper to construct a SafeCommand with environment-injected API keys (never in argv).
 */
export function finalizeManifestCommand(params: {
  manifest: NodeManifest;
  binary: string;
  args: string[];
  stdinLines?: string[];
  timeoutSec?: number;
  maxOutputBytes?: number;
  workDirRel?: string;
  ctx?: ManifestBuildContext;
}): SafeCommand {
  const { manifest, binary, stdinLines, timeoutSec, maxOutputBytes, workDirRel, ctx } = params;
  const filtered = ctx?.supportedFlags
    ? filterSupportedArgs(params.args, ctx.supportedFlags).args
    : params.args;

  // Validate every single argv token against shell metacharacters
  for (const token of filtered) {
    assertNoShellMetacharacters(token, `${binary} arg`);
  }

  const env: Record<string, string> = {};
  const redactPatterns: string[] = [];

  for (const keySpec of manifest.requiredApiKeys ?? []) {
    const keyVal = ctx?.apiKeys?.[keySpec.id];
    if (keyVal && keyVal.trim()) {
      env[keySpec.envVar] = keyVal.trim();
      redactPatterns.push(keyVal.trim());
    }
  }

  // Defense-in-depth: ensure no API key ever slipped into argv
  for (const secret of redactPatterns) {
    for (const arg of filtered) {
      if (arg.includes(secret)) {
        throw new Error(`Security violation: API key leaked into argv for ${binary}`);
      }
    }
  }

  return buildSafeCommand({
    binary,
    args: filtered,
    stdinLines,
    env: Object.keys(env).length > 0 ? env : undefined,
    timeoutSec: timeoutSec ?? 300,
    maxOutputBytes: maxOutputBytes ?? 25 * 1024 * 1024,
    workDirRel,
    redactPatterns: redactPatterns.length > 0 ? redactPatterns : undefined,
  });
}
