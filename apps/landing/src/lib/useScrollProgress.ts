import { useEffect, useState } from 'react';
import { CHAPTERS, clamp, type ChapterId } from './timeline';

export type ScrollProgressMap = Readonly<Record<ChapterId, number>>;

function createInitialMap(defaultProgress: number): Record<ChapterId, number> {
  const map = {} as Record<ChapterId, number>;
  for (const ch of CHAPTERS) {
    map[ch.id] = defaultProgress;
  }
  return map;
}

export interface ScrollDirectorState {
  readonly progressByChapter: ScrollProgressMap;
  readonly activeChapter: ChapterId;
  readonly reducedMotion: boolean;
}

/**
 * Single scroll director hook for the entire landing page.
 * Uses IntersectionObserver + rAF-throttled scroll listener to compute
 * deterministic 0..1 progress for every chapter in both scroll directions.
 */
export function useScrollProgress(): ScrollDirectorState {
  const [reducedMotion, setReducedMotion] = useState<boolean>(false);
  const [activeChapter, setActiveChapter] = useState<ChapterId>('cold-open');
  const [progressByChapter, setProgressByChapter] = useState<ScrollProgressMap>(() => createInitialMap(0));

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const applyReduced = (matches: boolean) => {
      setReducedMotion(matches);
      if (matches) {
        setProgressByChapter(createInitialMap(1));
      }
    };
    applyReduced(mq.matches);

    const onMediaChange = (event: MediaQueryListEvent) => applyReduced(event.matches);
    mq.addEventListener('change', onMediaChange);

    if (mq.matches) {
      return () => mq.removeEventListener('change', onMediaChange);
    }

    const elements = new Map<ChapterId, HTMLElement>();
    const visibleSet = new Set<ChapterId>();

    for (const ch of CHAPTERS) {
      const el = document.getElementById(ch.id);
      if (el) elements.set(ch.id, el);
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = entry.target.id as ChapterId;
          if (entry.isIntersecting) visibleSet.add(id);
          else visibleSet.delete(id);
        }
      },
      { rootMargin: '250px 0px 250px 0px', threshold: 0 },
    );

    for (const el of elements.values()) {
      observer.observe(el);
    }

    let rafId = 0;
    let lastHash: ChapterId = 'cold-open';

    const measure = () => {
      rafId = 0;
      const vh = window.innerHeight || 800;
      const next: Record<ChapterId, number> = createInitialMap(0);
      let currentActive: ChapterId = 'cold-open';
      let bestDistance = Number.POSITIVE_INFINITY;

      for (const ch of CHAPTERS) {
        const el = elements.get(ch.id);
        if (!el) continue;
        const rect = el.getBoundingClientRect();

        // Determine chapter progress:
        // 0 when section top sits near 35% of viewport, 1 when section bottom reaches 80% of viewport.
        const scrollableSpan = Math.max(rect.height - vh * 0.45, vh * 0.55);
        const startOffset = ch.index === 0 ? 0 : vh * 0.32;
        const travelled = startOffset - rect.top;
        const p = clamp(travelled / scrollableSpan, 0, 1);

        if (visibleSet.size === 0 || visibleSet.has(ch.id) || rect.bottom < 0 || rect.top > vh) {
          next[ch.id] = rect.bottom < 0 ? 1 : rect.top > vh ? 0 : p;
        } else {
          next[ch.id] = p;
        }

        const anchorY = vh * 0.38;
        const dist =
          rect.top <= anchorY && rect.bottom >= anchorY
            ? 0
            : Math.min(Math.abs(rect.top - anchorY), Math.abs(rect.bottom - anchorY));
        if (dist < bestDistance) {
          bestDistance = dist;
          currentActive = ch.id;
        }
      }

      setProgressByChapter(next);
      setActiveChapter(currentActive);

      if (window.scrollY > 40 && currentActive !== lastHash) {
        lastHash = currentActive;
        try {
          window.history.replaceState(null, '', `#${currentActive}`);
        } catch {
          // Ignore sandboxed history restrictions
        }
      }
    };

    const schedule = () => {
      if (!rafId) {
        rafId = window.requestAnimationFrame(measure);
      }
    };

    measure();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });

    return () => {
      mq.removeEventListener('change', onMediaChange);
      observer.disconnect();
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  return { progressByChapter, activeChapter, reducedMotion };
}
