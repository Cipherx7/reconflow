import type { ReconItem } from './types';

export interface SandboxResult {
  items: ReconItem[];
  logs: string[];
  durationMs: number;
}

export interface SandboxContext {
  items: ReconItem[];
  nodeOutputs?: Record<string, ReconItem[]>;
  env?: Record<string, string>;
  timeoutMs?: number;
}

export function validateReturnedItems(raw: unknown): ReconItem[] {
  if (!Array.isArray(raw)) {
    throw new Error('JavaScript node must return an array of items (ReconItem[]).');
  }
  const normalized: ReconItem[] = [];
  const now = new Date().toISOString();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const value = typeof obj.value === 'string' ? obj.value.trim() : '';
    if (!value) continue;
    const kind = typeof obj.kind === 'string' ? obj.kind : 'url';
    const key = typeof obj.key === 'string' && obj.key ? obj.key : `${kind}:${value.toLowerCase()}`;
    const source = typeof obj.source === 'string' ? obj.source : 'javascript';
    const sources = Array.isArray(obj.sources) ? obj.sources.map(String) : [source];
    normalized.push({
      key,
      kind: kind as ReconItem['kind'],
      value,
      rootDomain: typeof obj.rootDomain === 'string' ? obj.rootDomain : undefined,
      source,
      sources,
      firstSeen: typeof obj.firstSeen === 'string' ? obj.firstSeen : now,
      metadata: obj.metadata && typeof obj.metadata === 'object' ? (obj.metadata as ReconItem['metadata']) : undefined,
    });
  }
  return normalized;
}

/**
 * Browser-side locked-down Web Worker sandbox.
 * Shadows network APIs (fetch, XMLHttpRequest, WebSocket, importScripts) and terminates after <= 5000ms.
 */
export async function runJsInBrowserSandbox(code: string, ctx: SandboxContext): Promise<SandboxResult> {
  const started = performance.now();
  const timeoutMs = Math.min(Math.max(ctx.timeoutMs ?? 5000, 100), 5000);

  if (typeof Worker === 'undefined') {
    throw new Error('Web Worker sandbox is unavailable in this environment.');
  }

  const workerSource = `
    "use strict";
    // Lock down network & script loading globals inside the worker
    const blocked = () => { throw new Error("Network and external I/O are disabled in the ReconFlow JS sandbox."); };
    self.fetch = blocked;
    self.XMLHttpRequest = blocked;
    self.WebSocket = blocked;
    self.EventSource = blocked;
    self.importScripts = blocked;

    self.onmessage = function(event) {
      const { code, items, nodeOutputs, env } = event.data;
      const logs = [];
      const sandboxConsole = {
        log: (...args) => logs.push(args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' ')),
        warn: (...args) => logs.push('[warn] ' + args.map(String).join(' ')),
        error: (...args) => logs.push('[err] ' + args.map(String).join(' ')),
      };
      const helpers = Object.freeze({
        uniqueBy: (arr, fn) => {
          const seen = new Set();
          return arr.filter(x => { const k = fn(x); if (seen.has(k)) return false; seen.add(k); return true; });
        },
        extractParams: (url) => {
          try { return Array.from(new URL(url).searchParams.keys()); } catch { return []; }
        },
        getHost: (val) => {
          try { return new URL(val.includes('://') ? val : 'https://' + val).hostname; } catch { return val; }
        }
      });
      try {
        const $input = Object.freeze({ all: () => items, first: () => items[0] || null, count: () => items.length });
        const $node = Object.freeze(nodeOutputs || {});
        const $env = Object.freeze(env || {});
        const fn = new Function(
          "items", "$input", "$node", "$env", "helpers", "console",
          '"use strict";\\n' + code
        );
        const result = fn(items, $input, $node, $env, helpers, sandboxConsole);
        self.postMessage({ ok: true, result, logs });
      } catch (err) {
        self.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err), logs });
      }
    };
  `;

  const blob = new Blob([workerSource], { type: 'application/javascript' });
  const blobUrl = URL.createObjectURL(blob);

  return new Promise<SandboxResult>((resolve, reject) => {
    const worker = new Worker(blobUrl);
    const timer = setTimeout(() => {
      worker.terminate();
      URL.revokeObjectURL(blobUrl);
      reject(new Error(`JavaScript sandbox timed out after ${timeoutMs}ms (CPU/infinite loop guard).`));
    }, timeoutMs);

    worker.onmessage = (event: MessageEvent<{ ok: boolean; result?: unknown; error?: string; logs?: string[] }>) => {
      clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(blobUrl);
      const durationMs = Math.round(performance.now() - started);
      if (!event.data.ok) {
        reject(new Error(event.data.error ?? 'JavaScript execution failed'));
        return;
      }
      try {
        const items = validateReturnedItems(event.data.result);
        resolve({ items, logs: event.data.logs ?? [], durationMs });
      } catch (err) {
        reject(err);
      }
    };

    worker.onerror = (err) => {
      clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(blobUrl);
      reject(new Error(err.message || 'JavaScript worker error'));
    };

    worker.postMessage({
      code,
      items: structuredClone(ctx.items),
      nodeOutputs: structuredClone(ctx.nodeOutputs ?? {}),
      env: ctx.env ?? {},
    });
  });
}
