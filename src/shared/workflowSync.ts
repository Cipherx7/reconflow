import type { WorkflowGraph } from './types';

/**
 * Computes a deterministic fingerprint of a workflow's persisted DRAFT state
 * (INCLUDING node positions, name, description) so no-op draft saves are skipped.
 * Volatile fields (`revision`, `draftRevision`, `updatedAt`, `draftUpdatedAt`, `createdAt`)
 * are intentionally excluded.
 */
export function computeWorkflowFingerprint(wf: WorkflowGraph): string {
  const payload = {
    id: wf.id,
    name: wf.name,
    description: wf.description,
    targetLabel: wf.targetLabel ?? '',
    archivedAt: wf.archivedAt ?? null,
    scheduleCron: wf.scheduleCron ?? null,
    nodes: wf.nodes.map((n) => ({
      id: n.id,
      type: n.type,
      position: {
        x: Math.round(n.position.x * 100) / 100,
        y: Math.round(n.position.y * 100) / 100,
      },
      data: {
        type: n.data.type,
        label: n.data.label,
        serverId: n.data.serverId ?? null,
        config: n.data.config,
      },
    })),
    edges: wf.edges.map((e) => ({
      id: e.id,
      source: e.source,
      sourceHandle: e.sourceHandle ?? 'out',
      target: e.target,
      targetHandle: e.targetHandle ?? 'in',
    })),
    scope: {
      inScope: wf.scope.inScope,
      outOfScope: wf.scope.outOfScope,
      notes: wf.scope.notes,
      authorized: wf.scope.authorized,
      authorizedAt: wf.scope.authorizedAt,
      authorizedBy: wf.scope.authorizedBy,
    },
    settings: wf.settings ?? null,
  };
  return JSON.stringify(payload);
}

export type RevisionConflictDecision =
  | 'ok'
  | 'idempotent_noop'
  | 'same_tab_fast_forward'
  | 'conflict';

export interface RevisionConflictInput {
  serverRevision: number;
  expectedRevision?: number;
  existingFingerprint: string;
  incomingFingerprint: string;
  lastEditorTabId?: string | null;
  clientTabId?: string | null;
}

/**
 * Evaluates optimistic concurrency on workflow draft saves:
 * - Identical content -> `idempotent_noop` (never 409, never bump draftRevision).
 * - Matching expectedRevision (or omitted) -> `ok`.
 * - Mismatched expectedRevision from the SAME browser tab -> `same_tab_fast_forward`.
 * - Mismatched expectedRevision from a DIFFERENT tab/device -> `conflict` (HTTP 409, NO version created).
 */
export function evaluateRevisionConflict(input: RevisionConflictInput): RevisionConflictDecision {
  if (input.existingFingerprint === input.incomingFingerprint) {
    return 'idempotent_noop';
  }
  if (input.expectedRevision === undefined || input.expectedRevision === input.serverRevision) {
    return 'ok';
  }
  if (input.clientTabId && input.lastEditorTabId && input.clientTabId === input.lastEditorTabId) {
    return 'same_tab_fast_forward';
  }
  return 'conflict';
}

export interface SaveExecutionResult {
  savedWorkflow?: WorkflowGraph;
  conflict?: boolean;
  offline?: boolean;
}

export interface SingleFlightSaverOptions {
  /** Debounce delay after the last edit before saving. Default: 2000ms. */
  debounceMs?: number;
  /** Maximum wait while user edits continuously before forcing a save. Default: 15000ms. */
  maxWaitMs?: number;
  /** Only show "Saving…" UI indicator if the save request takes longer than this. Default: 400ms. */
  savingIndicatorDelayMs?: number;
  getCurrentWorkflow: () => WorkflowGraph | null;
  performSave: (workflow: WorkflowGraph, seqAtStart: number) => Promise<SaveExecutionResult>;
  onSavingIndicatorChange?: (visible: boolean) => void;
}

/**
 * Calmer, single-flight draft autosave coordinator:
 * - Debounces 2s after the last edit, with a 15s maxWait ceiling during continuous editing.
 * - Guarantees at most ONE network PUT in flight at any moment.
 * - Skips saving when the current draft fingerprint matches the last synced fingerprint.
 * - Shows "Saving…" indicator ONLY if a save request runs longer than 400ms (zero flicker).
 * - Supports immediate `flushNow()` on blur, route change, or before Run.
 */
export class SingleFlightWorkflowSaver {
  private readonly debounceMs: number;
  private readonly maxWaitMs: number;
  private readonly savingIndicatorDelayMs: number;
  private readonly getCurrentWorkflow: () => WorkflowGraph | null;
  private readonly performSave: (workflow: WorkflowGraph, seqAtStart: number) => Promise<SaveExecutionResult>;
  private readonly onSavingIndicatorChange?: (visible: boolean) => void;

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlightPromise: Promise<void> | null = null;
  private pendingResync = false;
  private mutationSeq = 0;
  private lastSyncedFingerprintByWorkflow = new Map<string, string>();

  constructor(options: SingleFlightSaverOptions) {
    this.debounceMs = options.debounceMs ?? 2000;
    this.maxWaitMs = options.maxWaitMs ?? 15_000;
    this.savingIndicatorDelayMs = options.savingIndicatorDelayMs ?? 400;
    this.getCurrentWorkflow = options.getCurrentWorkflow;
    this.performSave = options.performSave;
    this.onSavingIndicatorChange = options.onSavingIndicatorChange;
  }

  getMutationSeq(): number {
    return this.mutationSeq;
  }

  markSynced(wf: WorkflowGraph): void {
    this.lastSyncedFingerprintByWorkflow.set(wf.id, computeWorkflowFingerprint(wf));
  }

  clearSynced(workflowId?: string): void {
    if (workflowId) {
      this.lastSyncedFingerprintByWorkflow.delete(workflowId);
    } else {
      this.lastSyncedFingerprintByWorkflow.clear();
    }
  }

  isDirty(workflowId?: string): boolean {
    const wf = this.getCurrentWorkflow();
    if (!wf) return false;
    if (workflowId && wf.id !== workflowId) return false;
    const syncedFp = this.lastSyncedFingerprintByWorkflow.get(wf.id);
    return syncedFp !== computeWorkflowFingerprint(wf);
  }

  cancel(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.maxWaitTimer) {
      clearTimeout(this.maxWaitTimer);
      this.maxWaitTimer = null;
    }
    this.pendingResync = false;
  }

  schedule(): void {
    this.mutationSeq += 1;

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    if (this.inFlightPromise) {
      this.pendingResync = true;
      return;
    }

    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (this.maxWaitTimer) {
        clearTimeout(this.maxWaitTimer);
        this.maxWaitTimer = null;
      }
      void this.triggerDrain();
    }, this.debounceMs);

    if (!this.maxWaitTimer && this.maxWaitMs > this.debounceMs) {
      this.maxWaitTimer = setTimeout(() => {
        this.maxWaitTimer = null;
        if (this.debounceTimer) {
          clearTimeout(this.debounceTimer);
          this.debounceTimer = null;
        }
        void this.triggerDrain();
      }, this.maxWaitMs);
    }
  }

  async flushNow(): Promise<void> {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.maxWaitTimer) {
      clearTimeout(this.maxWaitTimer);
      this.maxWaitTimer = null;
    }
    if (this.inFlightPromise) {
      if (this.isDirty()) {
        this.pendingResync = true;
      }
      await this.inFlightPromise;
      return;
    }
    await this.triggerDrain();
  }

  private triggerDrain(): Promise<void> {
    if (this.inFlightPromise) {
      this.pendingResync = true;
      return this.inFlightPromise;
    }

    let finished = false;
    const drainPromise = (async () => {
      try {
        while (true) {
          this.pendingResync = false;
          const wf = this.getCurrentWorkflow();
          if (!wf) break;

          const currentFp = computeWorkflowFingerprint(wf);
          const syncedFp = this.lastSyncedFingerprintByWorkflow.get(wf.id);
          if (syncedFp === currentFp) {
            break;
          }

          const seqAtStart = this.mutationSeq;
          let indicatorShown = false;
          const indicatorTimer =
            this.onSavingIndicatorChange && this.savingIndicatorDelayMs > 0
              ? setTimeout(() => {
                  indicatorShown = true;
                  this.onSavingIndicatorChange?.(true);
                }, this.savingIndicatorDelayMs)
              : null;

          let result: SaveExecutionResult;
          try {
            result = await this.performSave(wf, seqAtStart);
          } finally {
            if (indicatorTimer) clearTimeout(indicatorTimer);
            if (indicatorShown) {
              this.onSavingIndicatorChange?.(false);
            }
          }

          if (result.savedWorkflow) {
            this.lastSyncedFingerprintByWorkflow.set(
              result.savedWorkflow.id,
              computeWorkflowFingerprint(result.savedWorkflow),
            );
          }

          if (result.conflict || result.offline) {
            break;
          }

          const latestWf = this.getCurrentWorkflow();
          if (!latestWf || latestWf.id !== wf.id) break;
          const latestFp = computeWorkflowFingerprint(latestWf);
          const latestSynced = this.lastSyncedFingerprintByWorkflow.get(latestWf.id);
          if (!this.pendingResync && latestFp === latestSynced) {
            break;
          }
        }
      } finally {
        finished = true;
        this.inFlightPromise = null;
      }
    })();

    if (!finished) {
      this.inFlightPromise = drainPromise;
    }
    return drainPromise;
  }
}
