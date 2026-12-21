// SPDX-License-Identifier: AGPL-3.0-only
/* Pure deterministic scroll timeline helpers for ReconFlow landing page.
 * Every scene state is a pure function of progress (0..1) so it scrubs cleanly
 * in both directions and can be verified with unit tests.
 */

export type ChapterId =
  | 'cold-open'
  | 'one-word'
  | 'listening'
  | 'noise'
  | 'table'
  | 'not-on-our-machine'
  | 'try-it'
  | 'toolbelt'
  | 'templates'
  | 'control'
  | 'triggers'
  | 'trust'
  | 'open-source'
  | 'pricing'
  | 'close';

export interface ChapterMeta {
  readonly index: number;
  readonly id: ChapterId;
  readonly label: string;
}

export const CHAPTERS: readonly ChapterMeta[] = [
  { index: 0, id: 'cold-open', label: 'Trigger' },
  { index: 1, id: 'one-word', label: 'Surface' },
  { index: 2, id: 'listening', label: 'The run' },
  { index: 3, id: 'noise', label: 'Signal' },
  { index: 4, id: 'table', label: 'Inventory' },
  { index: 5, id: 'not-on-our-machine', label: 'Your servers' },
  { index: 6, id: 'try-it', label: 'Demo' },
  { index: 7, id: 'toolbelt', label: 'Tools' },
  { index: 8, id: 'templates', label: 'Templates' },
  { index: 9, id: 'control', label: 'Runs & Explorer' },
  { index: 10, id: 'triggers', label: 'Triggers' },
  { index: 11, id: 'trust', label: 'Safety' },
  { index: 12, id: 'open-source', label: 'Open source' },
  { index: 13, id: 'pricing', label: 'Pricing' },
  { index: 14, id: 'close', label: 'Start' },
];

export function clamp(value: number, min = 0, max = 1): number {
  if (Number.isNaN(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function segment(progress: number, start: number, end: number): number {
  if (end <= start) return progress >= end ? 1 : 0;
  return clamp((progress - start) / (end - start), 0, 1);
}

export function easeOutCubic(t: number): number {
  const c = clamp(t, 0, 1);
  return 1 - Math.pow(1 - c, 3);
}

/** Chapter 0: Cold open (Trigger -> Target) */
export function computeColdOpenState(progress: number, domain = 'example.com') {
  const p = clamp(progress);
  const typeFraction = segment(p, 0, 0.45);
  const charCount = Math.round(typeFraction * domain.length);
  return {
    typedDomain: domain.slice(0, charCount),
    typingComplete: charCount >= domain.length,
    nodeOpacity: easeOutCubic(segment(p, 0.25, 0.65)),
    questionOpacity: easeOutCubic(segment(p, 0.45, 0.8)),
    cueOpacity: 1 - segment(p, 0.72, 0.98),
  };
}

/** Chapter 1: One word */
export function computeOneWordState(progress: number) {
  const p = clamp(progress);
  const ring1 = easeOutCubic(segment(p, 0.05, 0.65));
  const ring2 = easeOutCubic(segment(p, 0.22, 0.82));
  const ring3 = easeOutCubic(segment(p, 0.4, 0.98));
  return {
    rings: [
      { scale: 0.45 + ring1 * 1.15, opacity: ring1 > 0 ? Math.max(0.18, 0.65 * (1 - ring1 * 0.65)) : 0 },
      { scale: 0.45 + ring2 * 1.65, opacity: ring2 > 0 ? Math.max(0.14, 0.52 * (1 - ring2 * 0.65)) : 0 },
      { scale: 0.45 + ring3 * 2.15, opacity: ring3 > 0 ? Math.max(0.1, 0.4 * (1 - ring3 * 0.65)) : 0 },
    ] as const,
    pulseActive: p > 0.04 && p < 0.95,
    questionVisible: p >= 0.55,
  };
}

/** Chapter 2: Listening */
export function computeListeningState(progress: number, totalSubdomains: number) {
  const p = clamp(progress);
  const subfinderIn = easeOutCubic(segment(p, 0.02, 0.24));
  const amassIn = easeOutCubic(segment(p, 0.14, 0.36));
  const edgeProgress = easeOutCubic(segment(p, 0.12, 0.44));
  const pointsFraction = segment(p, 0.28, 0.92);
  const visibleCount = Math.round(pointsFraction * totalSubdomains);
  return {
    subfinderIn,
    amassIn,
    edgeProgress,
    visibleCount,
    showProductLine: p >= 0.42,
  };
}

/** Chapter 3: Noise */
export function computeNoiseState(progress: number) {
  const p = clamp(progress);
  const wallOpacity = easeOutCubic(segment(p, 0.02, 0.25));
  const filterIn = easeOutCubic(segment(p, 0.28, 0.52));
  const jsIn = easeOutCubic(segment(p, 0.42, 0.66));
  const combedRatio = easeOutCubic(segment(p, 0.48, 0.92));
  return {
    wallOpacity,
    filterIn,
    jsIn,
    combedRatio,
  };
}

/** Chapter 4: The table (4 distinct scroll stages: 0 raw, 1 deduped, 2 scope-guarded, 3 finding) */
export function computeTableState(progress: number) {
  const p = clamp(progress);
  let stage: 0 | 1 | 2 | 3 = 0;
  if (p >= 0.74) stage = 3;
  else if (p >= 0.48) stage = 2;
  else if (p >= 0.24) stage = 1;
  else stage = 0;

  const stageLabels: readonly string[] = [
    'Stage 1 of 4 · Raw stream with duplicates',
    'Stage 2 of 4 · Deduplicated and merged by host',
    'Stage 3 of 4 · Out-of-scope assets dropped',
    'Stage 4 of 4 · Clean inventory with masked secrets & 1 finding',
  ];

  return {
    stage,
    stageLabel: stageLabels[stage] ?? stageLabels[0]!,
    showDiffStrip: stage >= 3,
    highlightFinding: stage >= 3,
  };
}

/** Chapter 5: Not on our machine */
export function computeRemoteState(progress: number, installCommandLength: number) {
  const p = clamp(progress);
  const lineProgress = easeOutCubic(segment(p, 0.04, 0.36));
  const vpsLit = p >= 0.28;
  const typedChars = Math.round(segment(p, 0.3, 0.74) * installCommandLength);
  const signatureProgress = easeOutCubic(segment(p, 0.62, 0.96));
  return {
    lineProgress,
    vpsLit,
    typedChars,
    signatureProgress,
  };
}

/** Toolbelt progress helper */
export function computeToolbeltState(progress: number, toolCount: number) {
  const p = clamp(progress);
  const visibleCount = Math.max(2, Math.round(segment(p, 0, 0.85) * toolCount));
  const edgeProgress = easeOutCubic(segment(p, 0.1, 0.9));
  return {
    visibleCount,
    edgeProgress,
  };
}

/** Open source / Roadmap helper */
export function computeOsintState(progress: number, plannedCount: number) {
  const p = clamp(progress);
  const widen = easeOutCubic(segment(p, 0.05, 0.65));
  const visiblePlanned = Math.max(2, Math.round(segment(p, 0.12, 0.88) * plannedCount));
  return {
    widen,
    visiblePlanned,
  };
}
