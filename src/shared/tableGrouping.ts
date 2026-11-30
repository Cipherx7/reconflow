import type { ReconItem } from './types';

export interface GroupedTableRow {
  groupKey: string;
  primary: ReconItem;
  items: ReconItem[];
  totalCount: number;
  /**
   * Extra occurrences beyond the primary entry when found MORE than twice (`totalCount > 2`).
   * For example: 3 occurrences -> extraCount = 2 (+2), 4 occurrences -> extraCount = 3 (+3),
   * 6 occurrences -> extraCount = 5 (+5). 0 when totalCount <= 2.
   */
  extraCount: number;
  allSources: string[];
}

export function getTableGroupKey(item: ReconItem): string {
  const normVal = item.value.trim().toLowerCase();
  if (item.kind === 'dns_record') {
    const recType = String(item.metadata?.recordType ?? item.meta?.recordType ?? '').toUpperCase();
    return `${item.kind}|${recType}|${normVal}`;
  }
  return `${item.kind}|${normVal}`;
}

/**
 * Groups table items by asset identity:
 * - Items found 1 or 2 times render directly as normal rows (`extraCount = 0`).
 * - Items found MORE than 2 times (`count > 2`) collapse into one primary row with an
 *   expandable `+N` badge (`+2` for 3, `+3` for 4, `+5` for 6, etc.) so repetitive records
 *   (e.g., 6 Cloudflare NS/MX/SOA IPs or repeated findings) stay scannable without losing data.
 */
export function groupTableItems(items: ReconItem[]): GroupedTableRow[] {
  const buckets = new Map<string, ReconItem[]>();
  const order: string[] = [];

  for (const item of items) {
    const gk = getTableGroupKey(item);
    const existing = buckets.get(gk);
    if (existing) {
      existing.push(item);
    } else {
      buckets.set(gk, [item]);
      order.push(gk);
    }
  }

  const rows: GroupedTableRow[] = [];
  for (const gk of order) {
    const group = buckets.get(gk) ?? [];
    if (group.length === 0) continue;

    if (group.length > 2) {
      const sourceSet = new Set<string>();
      for (const it of group) {
        for (const src of it.sources) sourceSet.add(src);
      }
      rows.push({
        groupKey: gk,
        primary: group[0]!,
        items: group,
        totalCount: group.length,
        extraCount: group.length - 1,
        allSources: Array.from(sourceSet),
      });
    } else {
      for (const it of group) {
        rows.push({
          groupKey: `${gk}::${it.key}`,
          primary: it,
          items: [it],
          totalCount: 1,
          extraCount: 0,
          allSources: Array.from(new Set(it.sources)),
        });
      }
    }
  }

  return rows;
}
