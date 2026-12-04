import { CHAPTERS, type ChapterId } from '../lib/timeline';

export interface ChapterRailProps {
  readonly activeChapter: ChapterId;
}

export function ChapterRail({ activeChapter }: ChapterRailProps) {
  return (
    <nav className="chapter-rail" aria-label="Story chapters">
      {CHAPTERS.map((chapter) => {
        const isCurrent = chapter.id === activeChapter;
        return (
          <a
            key={chapter.id}
            href={`#${chapter.id}`}
            className="rail-link"
            aria-label={`${String(chapter.index).padStart(2, '0')} ${chapter.label}`}
            aria-current={isCurrent ? 'step' : undefined}
          >
            <span className="rail-dot" aria-hidden="true" />
            <span className="rail-tooltip" aria-hidden="true">
              {String(chapter.index).padStart(2, '0')} · {chapter.label}
            </span>
          </a>
        );
      })}
    </nav>
  );
}
