import {
  fromItemEnvelope,
  toItemEnvelope,
  validateJsOutput,
  type ItemEnvelope,
  type JsOutputValidationResult,
  type JsValidationIssue,
} from './envelope';
import type { ReconItem } from './types';

export interface SandboxLogLine {
  ts: string;
  level: 'log' | 'warn' | 'error';
  text: string;
}

export interface SandboxResult {
  items: ReconItem[];
  envelopes: ItemEnvelope[];
  rawOutput?: unknown;
  logs: string[];
  structuredLogs: SandboxLogLine[];
  durationMs: number;
  sizeBytes: number;
  validation: JsOutputValidationResult;
}

export interface SandboxContext {
  items: ReconItem[] | ItemEnvelope[];
  nodeOutputs?: Record<string, ReconItem[] | ItemEnvelope[]>;
  env?: Record<string, string>;
  timeoutMs?: number;
  sourceName?: string;
}

function normalizeInputToEnvelopes(list: ReconItem[] | ItemEnvelope[]): ItemEnvelope[] {
  return list.map((entry) => {
    if ('key' in entry && 'kind' in entry) {
      return toItemEnvelope(entry as ReconItem);
    }
    return entry as ItemEnvelope;
  });
}

export function validateReturnedItems(raw: unknown, defaultSource = 'javascript'): ReconItem[] {
  const check = validateJsOutput(raw, { defaultSource });
  if (!check.valid) {
    const first = check.errors[0]?.message ?? 'JavaScript node returned invalid JSON output.';
    throw new Error(first);
  }
  return check.envelopes.map((env) => fromItemEnvelope(env, defaultSource));
}

function extractLineAndCol(stack?: string, message?: string): { line?: number; column?: number } {
  const combined = `${stack ?? ''}\n${message ?? ''}`;
  // Match Function / eval / blob frames: ":<line>:<col>"
  const match = combined.match(/(?:<anonymous>|eval|reconflow-sandbox\.js|blob:[^):]+):(\d+):(\d+)/);
  if (match) {
    const rawLine = Number(match[1]);
    const col = Number(match[2]);
    // Account for 2 wrapper lines ("use strict"; / function header)
    return { line: Math.max(1, rawLine - 2), column: col };
  }
  return {};
}

/**
 * Browser-side locked-down Web Worker sandbox.
 * Shadows network APIs (fetch, XMLHttpRequest, WebSocket, importScripts) and terminates after <= 5000ms.
 * Always resolves with full 5-step validation results (never throws on script errors so the inspector
 * can show exact line/column & validation errors in Pane C).
 */
export async function runJsInBrowserSandbox(
  code: string,
  ctx: SandboxContext,
): Promise<SandboxResult> {
  const started = performance.now();
  const timeoutMs = Math.min(Math.max(ctx.timeoutMs ?? 5000, 100), 5000);
  const inputEnvelopes = normalizeInputToEnvelopes(ctx.items);
  const nodeOutputsEnvelopes: Record<string, { items: ItemEnvelope[] }> = {};
  for (const [name, list] of Object.entries(ctx.nodeOutputs ?? {})) {
    nodeOutputsEnvelopes[name] = { items: normalizeInputToEnvelopes(list) };
  }

  if (typeof Worker === 'undefined') {
    const issue: JsValidationIssue = {
      step: 1,
      path: 'runtime',
      message: 'Web Worker sandbox is unavailable in this environment.',
    };
    return {
      items: [],
      envelopes: [],
      logs: [],
      structuredLogs: [],
      durationMs: Math.round(performance.now() - started),
      sizeBytes: 0,
      validation: {
        valid: false,
        stepFailed: 1,
        errors: [issue],
        truncatedErrorCount: 0,
        overflowCount: 0,
        summary: issue.message,
        envelopes: [],
        sizeBytes: 0,
        itemCount: 0,
      },
    };
  }

  const workerSource = `
    "use strict";
    const blocked = () => { throw new Error("Network and external I/O are disabled in the ReconFlow JS sandbox."); };
    self.fetch = blocked;
    self.XMLHttpRequest = blocked;
    self.WebSocket = blocked;
    self.EventSource = blocked;
    self.importScripts = blocked;

    function checkWorkerValue(val, path, ancestors, errors) {
      if (errors.length >= 21) return;
      if (val === undefined) { errors.push({ step: 2, path, message: path + ": contains undefined (not valid JSON)" }); return; }
      if (typeof val === "function") { errors.push({ step: 2, path, message: path + ": contains a function (not JSON-serialisable)" }); return; }
      if (typeof val === "symbol") { errors.push({ step: 2, path, message: path + ": contains a Symbol (not JSON-serialisable)" }); return; }
      if (typeof val === "bigint") { errors.push({ step: 2, path, message: path + ": contains a BigInt (not JSON-serialisable)" }); return; }
      if (typeof val === "number" && !Number.isFinite(val)) { errors.push({ step: 2, path, message: path + ": contains non-finite number " + String(val) }); return; }
      if (val === null || typeof val !== "object") return;
      if (ancestors.has(val)) { errors.push({ step: 2, path, message: path + ": contains a circular reference" }); return; }
      ancestors.add(val);
      if (Array.isArray(val)) {
        for (let i = 0; i < val.length; i++) {
          checkWorkerValue(val[i], path + "[" + i + "]", ancestors, errors);
          if (errors.length >= 21) break;
        }
      } else {
        const proto = Object.getPrototypeOf(val);
        if (proto !== Object.prototype && proto !== null) {
          errors.push({ step: 2, path, message: path + ": contains non-plain object (" + (val.constructor && val.constructor.name || "Object") + ")" });
          ancestors.delete(val);
          return;
        }
        const keys = Object.keys(val);
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          checkWorkerValue(val[k], path + "." + k, ancestors, errors);
          if (errors.length >= 21) break;
        }
      }
      ancestors.delete(val);
    }

    self.onmessage = function(event) {
      const { code, items, nodeOutputs, env } = event.data;
      const logs = [];
      const pushLog = (level, args) => {
        const text = args.map((a) => {
          if (typeof a === "string") return a;
          try { return JSON.stringify(a); } catch { return String(a); }
        }).join(" ");
        logs.push({ ts: new Date().toISOString(), level, text });
      };
      const sandboxConsole = {
        log: (...args) => pushLog("log", args),
        warn: (...args) => pushLog("warn", args),
        error: (...args) => pushLog("error", args),
      };
      const helpers = Object.freeze({
        uniqueBy: (arr, fn) => {
          const seen = new Set();
          return arr.filter((x) => { const k = fn(x); if (seen.has(k)) return false; seen.add(k); return true; });
        },
        extractParams: (url) => {
          try { return Array.from(new URL(url).searchParams.keys()); } catch { return []; }
        },
        getHost: (val) => {
          try { return new URL(String(val).includes("://") ? String(val) : "https://" + String(val)).hostname; } catch { return String(val); }
        },
        getRootDomain: (val) => {
          try {
            const host = new URL(String(val).includes("://") ? String(val) : "https://" + String(val)).hostname.toLowerCase();
            const parts = host.split(".");
            return parts.length >= 2 ? parts.slice(-2).join(".") : host;
          } catch { return String(val); }
        },
        groupBy: (arr, fn) => {
          const out = {};
          for (const x of arr) {
            const k = String(fn(x));
            if (!out[k]) out[k] = [];
            out[k].push(x);
          }
          return out;
        }
      });

      try {
        const $input = Object.freeze({
          items,
          all: () => items,
          first: () => items[0] || null,
          count: () => items.length,
        });
        const $node = Object.freeze(nodeOutputs || {});
        const $env = Object.freeze(env || {});
        const fn = new Function(
          "items", "$input", "$node", "$env", "helpers", "console",
          '"use strict";\\n' + code
        );
        const result = fn(items, $input, $node, $env, helpers, sandboxConsole);

        // Pre-check JSON serialisability inside worker before postMessage structuredClone strips or throws on functions/symbols/BigInt/circular
        const preErrors = [];
        checkWorkerValue(result, "output", new Set(), preErrors);
        if (preErrors.length > 0) {
          self.postMessage({ ok: true, preValidationErrors: preErrors, logs });
          return;
        }
        self.postMessage({ ok: true, result, logs });
      } catch (err) {
        self.postMessage({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          stack: err instanceof Error ? err.stack : "",
          logs,
        });
      }
    };
  `;

  const blob = new Blob([workerSource], { type: 'application/javascript' });
  const blobUrl = URL.createObjectURL(blob);

  return new Promise<SandboxResult>((resolve) => {
    const worker = new Worker(blobUrl);
    const timer = setTimeout(() => {
      worker.terminate();
      URL.revokeObjectURL(blobUrl);
      const durationMs = Math.round(performance.now() - started);
      resolve({
        items: [],
        envelopes: [],
        logs: [],
        structuredLogs: [],
        durationMs,
        sizeBytes: 0,
        validation: {
          valid: false,
          stepFailed: 1,
          errors: [
            {
              step: 1,
              path: 'runtime',
              message: `Execution timed out after ${timeoutMs}ms (infinite loop / CPU guard).`,
            },
          ],
          truncatedErrorCount: 0,
          overflowCount: 0,
          summary: `Execution timed out after ${timeoutMs}ms (infinite loop / CPU guard).`,
          envelopes: [],
          sizeBytes: 0,
          itemCount: 0,
        },
      });
    }, timeoutMs);

    worker.onmessage = (
      event: MessageEvent<{
        ok: boolean;
        result?: unknown;
        preValidationErrors?: JsValidationIssue[];
        error?: string;
        stack?: string;
        logs?: SandboxLogLine[];
      }>,
    ) => {
      clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(blobUrl);
      const durationMs = Math.round(performance.now() - started);
      const structuredLogs = event.data.logs ?? [];
      const logs = structuredLogs.map((l) => (l.level === 'log' ? l.text : `[${l.level}] ${l.text}`));

      if (!event.data.ok) {
        const loc = extractLineAndCol(event.data.stack, event.data.error);
        const locSuffix = loc.line ? ` (line ${loc.line}${loc.column ? `, col ${loc.column}` : ''})` : '';
        resolve({
          items: [],
          envelopes: [],
          logs,
          structuredLogs,
          durationMs,
          sizeBytes: 0,
          validation: {
            valid: false,
            stepFailed: 1,
            errors: [
              {
                step: 1,
                path: 'script',
                message: `${event.data.error ?? 'JavaScript execution failed'}${locSuffix}`,
                line: loc.line,
                column: loc.column,
              },
            ],
            truncatedErrorCount: 0,
            overflowCount: 0,
            summary: `${event.data.error ?? 'JavaScript execution failed'}${locSuffix}`,
            envelopes: [],
            sizeBytes: 0,
            itemCount: 0,
          },
        });
        return;
      }

      if (event.data.preValidationErrors && event.data.preValidationErrors.length > 0) {
        const errs = event.data.preValidationErrors;
        const overflow = Math.max(0, errs.length - 20);
        resolve({
          items: [],
          envelopes: [],
          logs,
          structuredLogs,
          durationMs,
          sizeBytes: 0,
          validation: {
            valid: false,
            stepFailed: 2,
            errors: errs.slice(0, 20),
            truncatedErrorCount: overflow,
            overflowCount: overflow,
            summary: errs[0]?.message ?? 'Output is not JSON-serialisable.',
            envelopes: [],
            sizeBytes: 0,
            itemCount: 0,
          },
        });
        return;
      }

      const validation = validateJsOutput(event.data.result, {
        defaultSource: ctx.sourceName ?? 'javascript',
      });
      const items = validation.valid
        ? validation.envelopes.map((env) => fromItemEnvelope(env, ctx.sourceName ?? 'javascript'))
        : [];
      resolve({
        items,
        envelopes: validation.envelopes,
        rawOutput: event.data.result,
        logs,
        structuredLogs,
        durationMs,
        sizeBytes: validation.sizeBytes,
        validation,
      });
    };

    worker.onerror = (err) => {
      clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(blobUrl);
      const durationMs = Math.round(performance.now() - started);
      resolve({
        items: [],
        envelopes: [],
        logs: [],
        structuredLogs: [],
        durationMs,
        sizeBytes: 0,
        validation: {
          valid: false,
          stepFailed: 1,
          errors: [
            {
              step: 1,
              path: 'script',
              message: err.message || 'JavaScript worker error',
              line: err.lineno ? Math.max(1, err.lineno - 2) : undefined,
              column: err.colno || undefined,
            },
          ],
          truncatedErrorCount: 0,
          overflowCount: 0,
          summary: err.message || 'JavaScript worker error',
          envelopes: [],
          sizeBytes: 0,
          itemCount: 0,
        },
      });
    };

    worker.postMessage({
      code,
      items: structuredClone(inputEnvelopes),
      nodeOutputs: structuredClone(nodeOutputsEnvelopes),
      env: ctx.env ?? {},
    });
  });
}
