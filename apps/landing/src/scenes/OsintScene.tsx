import { OSINT } from '../content';
import { RoadmapTeaser } from '../components/RoadmapTeaser';

export interface OsintSceneProps {
  readonly progress: number;
}

export function OsintScene({ progress }: OsintSceneProps) {
  return (
    <section id="osint" aria-label="Chapter 11: What is coming next — OSINT" className="chapter-section">
      <div className="chapter-container chapter-band">
        <div style={{ maxWidth: '680px', marginBottom: '28px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <p className="chapter-kicker">{OSINT.kicker}</p>
          <h2 className="display-lg">{OSINT.heading}</h2>
          <p className="lead">{OSINT.body}</p>
        </div>

        <RoadmapTeaser progress={progress} />

        <p className="open-question">{OSINT.openQuestion}</p>
      </div>
    </section>
  );
}
