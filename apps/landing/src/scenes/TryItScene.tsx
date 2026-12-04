import { TRY_IT } from '../content';
import { MiniRun } from '../components/MiniRun';

export interface TryItSceneProps {
  readonly reducedMotion: boolean;
}

export function TryItScene({ reducedMotion }: TryItSceneProps) {
  return (
    <section id="try-it" aria-label="Chapter 6: Try it" className="chapter-section">
      <div className="chapter-container chapter-band">
        <div style={{ maxWidth: '680px', marginBottom: '28px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <p className="chapter-kicker">{TRY_IT.kicker}</p>
          <h2 className="display-lg">{TRY_IT.heading}</h2>
          <p className="lead">{TRY_IT.body}</p>
        </div>

        <MiniRun reducedMotion={reducedMotion} />

        <p className="open-question">{TRY_IT.openQuestion}</p>
      </div>
    </section>
  );
}
