import type { ReactNode } from 'react';
import type { ChapterId } from '../lib/timeline';

export interface StickyStageProps {
  readonly id: ChapterId;
  readonly ariaLabel: string;
  readonly stageTitle: string;
  readonly stageMeta?: string;
  readonly narrative: ReactNode;
  readonly stage: ReactNode;
  readonly height?: 'medium' | 'tall';
}

/**
 * Editorial scroll split: narrative beats travel alongside a sticky canvas stage on desktop,
 * and collapse into a compact pinned visual band above the beats on narrow screens.
 */
export function StickyStage({
  id,
  ariaLabel,
  stageTitle,
  stageMeta,
  narrative,
  stage,
  height = 'medium',
}: StickyStageProps) {
  return (
    <section id={id} aria-label={ariaLabel} className="chapter-section">
      <div className="chapter-container">
        <div className="sticky-split">
          <div className={`sticky-narrative sticky-narrative--${height}`}>{narrative}</div>
          <div className="sticky-stage-col">
            <div className="stage-frame">
              <div className="stage-topbar">
                <span>{stageTitle}</span>
                {stageMeta && <span className="tabular">{stageMeta}</span>}
              </div>
              <div className="stage-canvas">{stage}</div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
