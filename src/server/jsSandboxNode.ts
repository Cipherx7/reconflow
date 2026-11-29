import vm from 'node:vm';
import { validateReturnedItems, type SandboxContext, type SandboxResult } from '../shared/jsSandbox';
import type { ReconItem } from '../shared/types';

/**
 * Server-side Node VM sandbox (no filesystem, no network, no process/require, 5s hard timeout).
 */
export async function runJsInNodeSandbox(code: string, ctx: SandboxContext): Promise<SandboxResult> {
  const started = Date.now();
  const timeoutMs = Math.min(Math.max(ctx.timeoutMs ?? 5000, 100), 5000);
  const logs: string[] = [];

  const clonedItems = JSON.parse(JSON.stringify(ctx.items)) as ReconItem[];
  const clonedOutputs = JSON.parse(JSON.stringify(ctx.nodeOutputs ?? {})) as Record<string, ReconItem[]>;

  const sandbox = Object.create(null) as Record<string, unknown>;
  sandbox.items = clonedItems;
  sandbox.$input = Object.freeze({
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
  });
  sandbox.console = Object.freeze({
    log: (...args: unknown[]) => logs.push(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')),
    warn: (...args: unknown[]) => logs.push(`[warn] ${args.map(String).join(' ')}`),
    error: (...args: unknown[]) => logs.push(`[err] ${args.map(String).join(' ')}`),
  });
  sandbox.URL = URL;

  const context = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
  });

  const wrapped = `(function() { "use strict";\n${code}\n})()`;
  const script = new vm.Script(wrapped, { filename: 'reconflow-sandbox.js' });
  const result = script.runInContext(context, { timeout: timeoutMs });
  const items = validateReturnedItems(result);

  return {
    items,
    logs,
    durationMs: Date.now() - started,
  };
}
