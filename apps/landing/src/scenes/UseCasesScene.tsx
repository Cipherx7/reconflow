import { USE_CASES } from '../content';
import { UseCaseScene } from '../components/UseCaseScene';

export interface UseCasesSceneProps {
  readonly progress: number;
}

export function UseCasesScene({ progress }: UseCasesSceneProps) {
  return (
    <section id="use-cases" aria-label="Chapter 8: Use cases" className="chapter-section">
      <div className="chapter-container chapter-band">
        <div style={{ maxWidth: '680px', marginBottom: '28px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <p className="chapter-kicker">{USE_CASES.kicker}</p>
          <h2 className="display-lg">{USE_CASES.heading}</h2>
          <p className="lead">{USE_CASES.body}</p>
        </div>

        <UseCaseScene progress={progress} />

        <p className="open-question">{USE_CASES.openQuestion}</p>
      </div>
    </section>
  );
}
