import { ONE_WORD } from '../content';
import { computeOneWordState } from '../lib/timeline';
import { NodeCard } from '../components/NodeCard';
import { StickyStage } from '../components/StickyStage';

export interface OneWordSceneProps {
  readonly progress: number;
}

export function OneWordScene({ progress }: OneWordSceneProps) {
  const state = computeOneWordState(progress);

  return (
    <StickyStage
      id="one-word"
      ariaLabel="Chapter 1: One word"
      stageTitle="surface-map · example.com"
      stageMeta="passive radius"
      height="medium"
      narrative={
        <>
          <div>
            <p className="chapter-kicker">{ONE_WORD.kicker}</p>
            <h2 className="display-lg">{ONE_WORD.heading}</h2>
          </div>

          <div className="beat-stack">
            <p className="lead">{ONE_WORD.body}</p>
          </div>

          <p className="open-question">{ONE_WORD.openQuestion}</p>
        </>
      }
      stage={
        <div
          style={{
            position: 'relative',
            width: '100%',
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {/* Three unlabelled expanding sonar rings */}
          {state.rings.map((ring, idx) => (
            <div
              key={idx}
              aria-hidden="true"
              style={{
                position: 'absolute',
                width: '170px',
                height: '170px',
                borderRadius: '50%',
                border: '1px solid var(--accent)',
                opacity: ring.opacity,
                transform: `scale(${ring.scale})`,
                pointerEvents: 'none',
              }}
            />
          ))}

          {/* Target node at the centre of the pulse */}
          <div style={{ position: 'relative', zIndex: 2 }}>
            <NodeCard
              category="INPUT"
              title="Target"
              summary="example.com"
              hasInput={false}
              hasOutput={true}
              status={state.pulseActive ? 'running' : 'done'}
              statusLabel={state.pulseActive ? 'listening' : 'ready'}
              active={true}
            />
          </div>
        </div>
      }
    />
  );
}
