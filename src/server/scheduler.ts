import { matchesCronMinute } from '../shared/cron';
import { db, DEFAULT_USER_EMAIL, DEFAULT_USER_ID } from './db';
import { startWorkflowRun } from './engine';
import type { ExecutionTransport } from './transport';

let schedulerTimer: ReturnType<typeof setInterval> | null = null;

function formatMinuteKey(d: Date): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
}

/**
 * Evaluates all persisted scheduled workflows against `now` and fires due runs with `trigger = 'schedule'`.
 * Idempotent per workflow per minute (backed by SQLite `scheduler_state`), so restarts never double-fire.
 */
export async function tickScheduler(
  now: Date = new Date(),
  options?: { transport?: ExecutionTransport; waitForCompletion?: boolean },
): Promise<string[]> {
  const scheduled = db.listAllScheduledWorkflows();
  const minuteKey = formatMinuteKey(now);
  const triggeredRunIds: string[] = [];

  for (const wf of scheduled) {
    const expr = wf.settings?.schedule;
    if (!expr || expr === 'manual') continue;
    if (!wf.scope.authorized || !wf.settings?.authorizedAckAt) continue;
    if (!matchesCronMinute(expr, now)) continue;

    const lastMinute = db.getLastScheduledMinute(wf.id);
    if (lastMinute === minuteKey) continue;

    // Skip if already running
    const wsId = wf.workspaceId ?? 'ws-default';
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
