import type { WorkflowGraph } from './types';

/**
 * Produces a deterministic content fingerprint for a workflow, ignoring volatile
 * sync metadata (`revision`, `updatedAt`, `createdAt`). Used to skip no-op saves
 * and detect idempotent retries (inspired by n8n's diff-gated autosave).
 */
export function computeWorkflowFingerprint(wf: WorkflowGraph): string {
  const canonical = {
    id: wf.id,
    name: wf.name,
    description: wf.description ?? '',
    targetLabel: wf.targetLabel ?? '',
    nodes: wf.nodes,
    edges: wf.edges,
    scope: {
      inScope: wf.scope.inScope,
      outOfScope: wf.scope.outOfScope,
      notes: wf.scope.notes,
      authorized: wf.scope.authorized,
      authorizedAt: wf.scope.authorizedAt,
      authorizedBy: wf.scope.authorizedBy,
    },
    settings: wf.settings ?? null,
    scheduleCron: wf.scheduleCron ?? null,
    archivedAt: wf.archivedAt ?? null,
  };
  return stableStringify(canonical);
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const pairs: string[] = [];
  for (const key of keys) {
    const v = obj[key];
    if (v === undefined) continue;
    pairs.push(`${JSON.stringify(key)}:${stableStringify(v)}`);
  }
  return `{${pairs.join(',')}}`;
}

export type RevisionDecision = 'accept' | 'idempotent_noop' | 'same_tab_fast_forward' | 'conflict';

export interface RevisionCheckInput {
  serverRevision: number;
  expectedRevision?: number;
  existingFingerprint: string;
  incomingFingerprint: string;
  lastEditorTabId?: string | null;
  clientTabId?: string | null;
}

/**
 * Server-side optimistic concurrency decision rule.
 * Prevents false "Updated in another tab" errors on idempotent retries or same-tab
 * queued saves while still catching genuine multi-tab / multi-device conflicts.
 */
export function evaluateRevisionConflict(input: RevisionCheckInput): RevisionDecision {
  if (input.incomingFingerprint === input.existingFingerprint) {
    return 'idempotent_noop';
  }
  if (typeof input.expectedRevision !== 'number') {
    return 'accept';
  }
  if (input.serverRevision === input.expectedRevision) {
    return 'accept';
  }
  if (
    input.clientTabId &&
    input.lastEditorTabId &&
    input.clientTabId === input.lastEditorTabId
  ) {
    return 'same_tab_fast_forward';
  }
  return 'conflict';
}

export interface SingleFlightSaveResult {
  savedWorkflow?: WorkflowGraph;
  conflict?: boolean;
  offline?: boolean;
}

export interface SingleFlightSaverOptions {
  debounceMs?: number;
  getCurrentWorkflow: () => WorkflowGraph | null;
  performSave: (wf: WorkflowGraph, seqAtStart: number) => Promise<SingleFlightSaveResult>;
}

/**
 * Single-flight serialized workflow autosave controller.
 *
 * Guarantees:
 * 1. At most ONE cloud save request is ever in flight at a time (eliminating
 *    self-racing PUTs from rapid edits or overlapping flushNow calls).
 * 2. If the user edits while a save is in flight, a single follow-up save drains
 *    automatically right after the in-flight request finishes — using the newly
 *    returned server revision.
 * 3. No-op flushes whose fingerprint matches the last synced state are skipped.
 */
export class SingleFlightWorkflowSaver {
  private readonly debounceMs: number;
  private readonly getCurrentWorkflow: () => WorkflowGraph | null;
  private readonly performSave: (wf: WorkflowGraph, seqAtStart: number) => Promise<SingleFlightSaveResult>;

  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlightPromise: Promise<void> | null = null;
  private pendingDrain = false;
  private mutationSeq = 0;
  private syncedFingerprints = new Map<string, string>();
  private dirtyWorkflowIds = new Set<string>();

  constructor(options: SingleFlightSaverOptions) {
    this.debounceMs = options.debounceMs ?? 800;
    this.getCurrentWorkflow = options.getCurrentWorkflow;
    this.performSave = options.performSave;
  }

  getMutationSeq(): number {
    return this.mutationSeq;
  }

  isDirty(workflowId: string): boolean {
    return this.dirtyWorkflowIds.has(workflowId);
  }

  /**
   * Records a known clean server/cloud baseline for a workflow (on load, save response,
   * settings save, version restore, or cross-tab live sync).
   */
  markSynced(wf: WorkflowGraph): void {
    this.syncedFingerprints.set(wf.id, computeWorkflowFingerprint(wf));
    this.dirtyWorkflowIds.delete(wf.id);
  }

  /**
   * Cancels any pending debounce timer (e.g. when switching workflows after flushing).
   */
  cancelPendingTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /**
   * Schedules a debounced autosave for the currently open workflow.
   */
  schedule(): number {
    const wf = this.getCurrentWorkflow();
    this.mutationSeq += 1;
    const seq = this.mutationSeq;
    if (!wf) return seq;

    const fp = computeWorkflowFingerprint(wf);
    if (this.syncedFingerprints.get(wf.id) === fp) {
      this.dirtyWorkflowIds.delete(wf.id);
      return seq;
    }

    this.dirtyWorkflowIds.add(wf.id);
    if (this.inFlightPromise) {
      // A save is already in flight — flag a follow-up drain instead of racing
      this.pendingDrain = true;
      return seq;
    }

    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.triggerDrain();
    }, this.debounceMs);
    return seq;
  }

  /**
   * Waits for any currently in-flight save to finish without triggering a new save.
   */
  async waitForIdle(): Promise<void> {
    while (this.inFlightPromise) {
      await this.inFlightPromise;
    }
  }

  /**
   * Immediately flushes any pending dirty edits in strict serial order.
   * Skips the network completely if the current workflow already matches the last synced state.
   */
  async flushNow(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    const wf = this.getCurrentWorkflow();
    if (!wf) {
      await this.waitForIdle();
      return;
    }

    const fp = computeWorkflowFingerprint(wf);
    if (this.syncedFingerprints.get(wf.id) !== fp) {
      this.dirtyWorkflowIds.add(wf.id);
      if (this.inFlightPromise) {
        this.pendingDrain = true;
      } else {
        await this.triggerDrain();
        return;
      }
    }

    await this.waitForIdle();
  }

  private async triggerDrain(): Promise<void> {
    if (this.inFlightPromise) {
      this.pendingDrain = true;
      await this.inFlightPromise;
      return;
    }

    const run = async () => {
      // Loop until no further edits arrived while saving
      for (;;) {
        this.pendingDrain = false;
        const wf = this.getCurrentWorkflow();
        if (!wf) break;

        const fpBefore = computeWorkflowFingerprint(wf);
        if (this.syncedFingerprints.get(wf.id) === fpBefore) {
          this.dirtyWorkflowIds.delete(wf.id);
          break;
        }

        const seqAtStart = this.mutationSeq;
        const result = await this.performSave(wf, seqAtStart);

        if (result.conflict) {
          if (result.savedWorkflow) {
            this.markSynced(result.savedWorkflow);
          } else {
            this.dirtyWorkflowIds.delete(wf.id);
          }
          this.pendingDrain = false;
          break;
        }

        if (result.offline) {
          // Offline queue holds the snapshot; stop tight-looping until online retry fires
          this.pendingDrain = false;
          break;
        }

        if (result.savedWorkflow) {
          this.syncedFingerprints.set(result.savedWorkflow.id, computeWorkflowFingerprint(result.savedWorkflow));
        } else {
          this.syncedFingerprints.set(wf.id, fpBefore);
        }

        // Check if newer edits occurred while the request was in flight
        const latest = this.getCurrentWorkflow();
        if (latest && latest.id === wf.id) {
          const latestFp = computeWorkflowFingerprint(latest);
          if (this.syncedFingerprints.get(latest.id) !== latestFp) {
            this.dirtyWorkflowIds.add(latest.id);
            this.pendingDrain = true;
          } else {
            this.dirtyWorkflowIds.delete(latest.id);
          }
        }

        if (!this.pendingDrain) break;
      }
    };

    const p = run().finally(() => {
      if (this.inFlightPromise === p) {
        this.inFlightPromise = null;
      }
    });
    this.inFlightPromise = p;
    await p;
  }
}
