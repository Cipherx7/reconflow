/**
 * Zero-dependency 5-field cron expression parser, validator, matcher, and next-run previewer.
 * Fields: minute (0-59), hour (0-23), day-of-month (1-31), month (1-12), day-of-week (0-6, 0=Sun).
 */

export const SCHEDULE_PRESETS = [
  { id: 'manual', label: 'Manual only', cron: 'manual' },
  { id: 'hourly', label: 'Hourly (at :00)', cron: '0 * * * *' },
  { id: 'daily', label: 'Daily (03:00 UTC)', cron: '0 3 * * *' },
  { id: 'weekly', label: 'Weekly (Mon 03:00 UTC)', cron: '0 3 * * 1' },
] as const;

interface ParsedField {
  any: boolean;
  values: Set<number>;
}

export interface ParsedCron {
  minute: ParsedField;
  hour: ParsedField;
  dom: ParsedField;
  month: ParsedField;
  dow: ParsedField;
}

function parseField(expr: string, min: number, max: number): ParsedField | null {
  const clean = expr.trim();
  if (!clean) return null;
  if (clean === '*') return { any: true, values: new Set() };

  const values = new Set<number>();
  for (const part of clean.split(',')) {
    const [rangePart, stepStr] = part.split('/');
    if (!rangePart) return null;
    const step = stepStr !== undefined ? Number(stepStr) : 1;
    if (!Number.isInteger(step) || step <= 0) return null;

    if (rangePart === '*') {
      for (let v = min; v <= max; v += step) values.add(v);
    } else if (rangePart.includes('-')) {
      const [startStr, endStr] = rangePart.split('-');
      const start = Number(startStr);
      const end = Number(endStr);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) {
        return null;
      }
      for (let v = start; v <= end; v += step) values.add(v);
    } else {
      const val = Number(rangePart);
      if (!Number.isInteger(val) || val < min || val > max) return null;
      if (stepStr !== undefined) {
        for (let v = val; v <= max; v += step) values.add(v);
      } else {
        values.add(val);
      }
    }
  }

  return values.size > 0 ? { any: false, values } : null;
}

export function parseCron(expr: string): ParsedCron | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const minute = parseField(parts[0]!, 0, 59);
  const hour = parseField(parts[1]!, 0, 23);
  const dom = parseField(parts[2]!, 1, 31);
  const month = parseField(parts[3]!, 1, 12);
  const dow = parseField(parts[4]!, 0, 6);
  if (!minute || !hour || !dom || !month || !dow) return null;
  return { minute, hour, dom, month, dow };
}

export function validateScheduleExpression(schedule: string): { valid: boolean; error?: string } {
  const clean = schedule.trim();
  if (!clean || clean === 'manual') return { valid: true };
  if (!parseCron(clean)) {
    return {
      valid: false,
      error: 'Invalid cron expression. Use 5 fields: minute hour day-of-month month day-of-week (e.g. "0 3 * * *").',
    };
  }
  return { valid: true };
}

export function matchesCronMinute(expr: string, date: Date): boolean {
  if (!expr || expr === 'manual') return false;
  const parsed = parseCron(expr);
  if (!parsed) return false;
  const m = date.getUTCMinutes();
  const h = date.getUTCHours();
  const dom = date.getUTCDate();
  const mon = date.getUTCMonth() + 1;
  const dow = date.getUTCDay();

  return (
    (parsed.minute.any || parsed.minute.values.has(m)) &&
    (parsed.hour.any || parsed.hour.values.has(h)) &&
    (parsed.dom.any || parsed.dom.values.has(dom)) &&
    (parsed.month.any || parsed.month.values.has(mon)) &&
    (parsed.dow.any || parsed.dow.values.has(dow))
  );
}

/**
 * Computes the next UTC Date matching the 5-field cron expression strictly after `fromDate`.
 * Returns null for 'manual' or invalid expressions.
 */
export function getNextCronDate(expr: string, fromDate: Date = new Date()): Date | null {
  if (!expr || expr === 'manual') return null;
  const parsed = parseCron(expr);
  if (!parsed) return null;

  const cursor = new Date(fromDate.getTime());
  cursor.setUTCSeconds(0, 0);
  cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);

  // Scan up to 366 days ahead (fast jumps on month/day/hour mismatches)
  const limitMs = fromDate.getTime() + 366 * 24 * 60 * 60 * 1000;
  while (cursor.getTime() <= limitMs) {
    const mon = cursor.getUTCMonth() + 1;
    if (!parsed.month.any && !parsed.month.values.has(mon)) {
      cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }
    const dom = cursor.getUTCDate();
    const dow = cursor.getUTCDay();
    if ((!parsed.dom.any && !parsed.dom.values.has(dom)) || (!parsed.dow.any && !parsed.dow.values.has(dow))) {
      cursor.setUTCDate(cursor.getUTCDate() + 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }
    const h = cursor.getUTCHours();
    if (!parsed.hour.any && !parsed.hour.values.has(h)) {
      cursor.setUTCHours(cursor.getUTCHours() + 1, 0, 0, 0);
      continue;
    }
    const m = cursor.getUTCMinutes();
    if (!parsed.minute.any && !parsed.minute.values.has(m)) {
      cursor.setUTCMinutes(cursor.getUTCMinutes() + 1, 0, 0);
      continue;
    }
    return cursor;
  }
  return null;
}

export function formatUtcMinuteKey(date: Date): string {
  return date.toISOString().slice(0, 16);
}

/**
 * Computes the next scheduled UTC Date taking an optional one-shot `skipNextScheduledAt` marker into account.
 * If the immediate next cron occurrence matches the skipped minute, returns the occurrence strictly after it.
 */
export function getEffectiveNextCronDate(
  expr: string,
  fromDate: Date = new Date(),
  skipNextScheduledAt?: string | null,
): Date | null {
  const first = getNextCronDate(expr, fromDate);
  if (!first) return null;
  if (!skipNextScheduledAt) return first;
  const skipDate = new Date(skipNextScheduledAt);
  if (Number.isNaN(skipDate.getTime())) return first;
  if (formatUtcMinuteKey(first) === formatUtcMinuteKey(skipDate)) {
    return getNextCronDate(expr, first);
  }
  return first;
}

export function describeSchedule(expr: string): string {
  const clean = expr.trim();
  if (!clean || clean === 'manual') return 'Manual';
  if (clean === '0 * * * *') return 'Hourly';
  if (clean === '0 3 * * *') return 'Daily';
  if (clean === '0 3 * * 1') return 'Weekly';
  return `Cron (${clean})`;
}
