import vm from 'node:vm';
import {
  fromItemEnvelope,
  toItemEnvelope,
  validateJsOutput,
  type ItemEnvelope,
} from '../shared/envelope';
import type { SandboxContext, SandboxLogLine, SandboxResult } from '../shared/jsSandbox';
import type { ReconItem } from '../shared/types';

function toEnvelopes(list: ReconItem[] | ItemEnvelope[]): ItemEnvelope[] {
  return list.map((entry) => ('key' in entry && 'kind' in entry ? toItemEnvelope(entry as ReconItem) : (entry as ItemEnvelope)));
}

/**
 * Server-side Node VM sandbox (no filesystem, no network, no process/require, 5s hard timeout).
 * Uses the exact same canonical item envelope and 5-step validator as the browser Web Worker sandbox.
 */
export async function runJsInNodeSandbox(code: string, ctx: SandboxContext): Promise<SandboxResult> {
  const started = Date.now();
  const timeoutMs = Math.min(Math.max(ctx.timeoutMs ?? 5000, 100), 5000);
  const structuredLogs: SandboxLogLine[] = [];
  const pushLog = (level: 'log' | 'warn' | 'error', args: unknown[]) => {
    const text = args
      .map((a) => {
        if (typeof a === 'string') return a;
        try {
          return JSON.stringify(a);
        } catch {
          return String(a);
        }
      })
      .join(' ');
    structuredLogs.push({ ts: new Date().toISOString(), level, text });
  };

  const clonedItems = JSON.parse(JSON.stringify(toEnvelopes(ctx.items))) as ItemEnvelope[];
  const clonedOutputs: Record<string, { items: ItemEnvelope[] }> = {};
  for (const [k, v] of Object.entries(ctx.nodeOutputs ?? {})) {
    clonedOutputs[k] = { items: JSON.parse(JSON.stringify(toEnvelopes(v))) as ItemEnvelope[] };
  }

  const sandbox = Object.create(null) as Record<string, unknown>;
  sandbox.items = clonedItems;
  sandbox.$input = Object.freeze({
    items: clonedItems,
    all: () => clonedItems,
    first: () => clonedItems[0] ?? null,
    count: () => clonedItems.length,
  });
  sandbox.$node = Object.freeze(clonedOutputs);
  sandbox.$env = Object.freeze({ ...(ctx.env ?? {}) });
  sandbox.helpers = Object.freeze({
    uniqueBy: <T>(arr: T[], fn: (x: T) => string) => {
      const seen = new Set<string>();
      return arr.filter((x) => {
        const k = fn(x);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    },
    extractParams: (url: string) => {
      try {
        return Array.from(new URL(url).searchParams.keys());
      } catch {
        return [];
      }
    },
    getHost: (val: string) => {
      try {
        return new URL(val.includes('://') ? val : `https://${val}`).hostname;
      } catch {
        return val;
      }
    },
    getRootDomain: (val: string) => {
      try {
        const host = new URL(val.includes('://') ? val : `https://${val}`).hostname.toLowerCase();
        const parts = host.split('.');
        return parts.length >= 2 ? parts.slice(-2).join('.') : host;
      } catch {
        return val;
      }
    },
    groupBy: <T>(arr: T[], fn: (x: T) => string) => {
      const out: Record<string, T[]> = {};
      for (const x of arr) {
        const k = String(fn(x));
        if (!out[k]) out[k] = [];
        out[k].push(x);
      }
      return out;
    },
  });
  sandbox.console = Object.freeze({
    log: (...args: unknown[]) => pushLog('log', args),
    warn: (...args: unknown[]) => pushLog('warn', args),
    error: (...args: unknown[]) => pushLog('error', args),
  });
  sandbox.URL = URL;

  const context = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
  });

  const wrapped = `(function() { "use strict";\n${code}\n})()`;
  const script = new vm.Script(wrapped, { filename: 'reconflow-sandbox.js' });
  const result = script.runInContext(context, { timeout: timeoutMs });
  const validation = validateJsOutput(result, {
    defaultSource: ctx.sourceName ?? 'javascript',
  });
  if (!validation.valid) {
    throw new Error(validation.errors[0]?.message ?? 'JavaScript node returned invalid JSON output.');
  }

  const items = validation.envelopes.map((env) => fromItemEnvelope(env, ctx.sourceName ?? 'javascript'));
  return {
    items,
    envelopes: validation.envelopes,
    logs: structuredLogs.map((l) => (l.level === 'log' ? l.text : `[${l.level}] ${l.text}`)),
    structuredLogs,
    durationMs: Date.now() - started,
    sizeBytes: validation.sizeBytes,
    validation,
  };
}
