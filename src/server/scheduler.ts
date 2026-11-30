import { formatUtcMinuteKey, matchesCronMinute } from '../shared/cron';
import { db, DEFAULT_USER_EMAIL, DEFAULT_USER_ID } from './db';
import { emitWorkspaceWorkflowUpdate, recordWorkspaceActivity, startWorkflowRun } from './engine';
import type { ExecutionTransport } from './transport';

let schedulerTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Evaluates all persisted scheduled workflows against `now` and fires due runs with `trigger = 'schedule'`.
 * Idempotent per workflow per minute (backed by SQLite `scheduler_state`), so restarts never double-fire.
 */
export async function tickScheduler(
  now: Date = new Date(),
  options?: { transport?: ExecutionTransport; waitForCompletion?: boolean },
): Promise<string[]> {
  const scheduled = db.listAllScheduledWorkflows();
  const minuteKey = formatUtcMinuteKey(now);
  const triggeredRunIds: string[] = [];

  for (const wf of scheduled) {
    const expr = wf.settings?.schedule;
    if (!expr || expr === 'manual') continue;
    if (!wf.scope.authorized || !wf.settings?.authorizedAckAt) continue;
    if (!matchesCronMinute(expr, now)) continue;

    const lastMinute = db.getLastScheduledMinute(wf.id);
    if (lastMinute === minuteKey) continue;

    const wsId = wf.workspaceId ?? 'ws-default';

    // Honor one-shot "Run (skip next scheduled run)" marker
    if (wf.settings?.skipNextScheduledAt) {
      const skipDate = new Date(wf.settings.skipNextScheduledAt);
      if (!Number.isNaN(skipDate.getTime()) && formatUtcMinuteKey(skipDate) === minuteKey) {
        db.markScheduledMinute(wf.id, minuteKey);
        db.saveWorkflow(
          wsId,
          {
            ...wf,
            settings: {
              ...wf.settings,
              skipNextScheduledAt: null,
            },
          },
          { recordVersion: false },
        );
        recordWorkspaceActivity({
          workspaceId: wsId,
          workflowId: wf.id,
          workflowName: wf.name,
          runId: null,
          type: 'schedule_triggered',
          message: `Skipped scheduled run on ${wf.name} (manual run already completed)`,
        });
        emitWorkspaceWorkflowUpdate(wsId, wf.id);
        continue;
      }
    }

    // Skip if already running
    const latest = db.getLatestRunForWorkflow(wsId, wf.id);
    if (latest && (latest.status === 'running' || latest.status === 'queued' || latest.status === 'paused')) {
      continue;
    }

    db.markScheduledMinute(wf.id, minuteKey);
    try {
      const run = await startWorkflowRun({
        workspaceId: wsId,
        userId: DEFAULT_USER_ID,
        userEmail: DEFAULT_USER_EMAIL,
        graph: wf,
        trigger: 'schedule',
        transport: options?.transport,
        waitForCompletion: options?.waitForCompletion,
      });
      triggeredRunIds.push(run.id);
    } catch (err) {
      console.error(`[ReconFlow scheduler] failed to trigger ${wf.id}:`, err);
    }
  }

  return triggeredRunIds;
}

export function startScheduler(intervalMs = 30_000): void {
  if (schedulerTimer) return;
  schedulerTimer = setInterval(() => {
    void tickScheduler(new Date()).catch((err) => {
      console.error('[ReconFlow scheduler] tick error:', err);
    });
  }, intervalMs);
  schedulerTimer.unref?.();
}

export function stopScheduler(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}
