import { TOOLBELT } from '../content';
import { Toolbelt } from '../components/Toolbelt';

export interface ToolbeltSceneProps {
  readonly progress: number;
}

export function ToolbeltScene({ progress }: ToolbeltSceneProps) {
  return (
    <section id="toolbelt" aria-label="Chapter 7: The toolbelt" className="chapter-section">
      <div className="chapter-container chapter-band">
        <div style={{ maxWidth: '680px', marginBottom: '28px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <p className="chapter-kicker">{TOOLBELT.kicker}</p>
          <h2 className="display-lg">{TOOLBELT.heading}</h2>
          <p className="lead">{TOOLBELT.body}</p>
        </div>

        <Toolbelt progress={progress} />

        <p className="open-question">{TOOLBELT.openQuestion}</p>
      </div>
    </section>
  );
}
