import { NOISE } from '../content';
import { RAW_NOISE_LINES } from '../lib/demoData';
import { computeNoiseState } from '../lib/timeline';
import { NodeCard } from '../components/NodeCard';
import { StickyStage } from '../components/StickyStage';

export interface NoiseSceneProps {
  readonly progress: number;
}

export function NoiseScene({ progress }: NoiseSceneProps) {
  const state = computeNoiseState(progress);
  const keptCount = RAW_NOISE_LINES.filter((l) => l.keep).length;
  const droppedCount = RAW_NOISE_LINES.length - keptCount;
  const isCombed = state.combedRatio > 0.45;

  return (
    <StickyStage
      id="noise"
      ariaLabel="Chapter 3: Noise"
      stageTitle="stream-filter · raw output -> clean records"
      stageMeta={isCombed ? `${keptCount} kept · ${droppedCount} dropped` : `${RAW_NOISE_LINES.length} raw lines`}
      height="tall"
      narrative={
        <>
          <div>
            <p className="chapter-kicker">{NOISE.kicker}</p>
            <h2 className="display-lg">{NOISE.heading}</h2>
          </div>

          <p className="lead">{NOISE.body}</p>

          <div className="beat-stack">
            {NOISE.beats.map((beat, idx) => {
              const active = idx === 0 ? !isCombed : isCombed;
              return (
                <div key={beat.title} className={`beat-block ${active ? 'beat-block--active' : ''}`}>
                  <h3>{beat.title}</h3>
                  <p>{beat.text}</p>
                </div>
              );
            })}
          </div>

          <p className="open-question">{NOISE.openQuestion}</p>
        </>
      }
      stage={
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            height: '100%',
            padding: '16px',
            gap: '14px',
          }}
        >
          {/* Filter + JavaScript nodes combing the stream */}
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: '12px',
            }}
          >
            <div
              style={{
                transform: `translateY(${(1 - state.filterIn) * 8}px)`,
              }}
            >
              <NodeCard
                compact
                category="FILTER"
                title="Filter"
                summary="drop static & wildcards"
                status={isCombed ? 'done' : 'running'}
                statusLabel={isCombed ? `${droppedCount} dropped` : 'filtering'}
              />
            </div>

            <span aria-hidden="true" className="mono" style={{ color: 'var(--accent)', fontSize: '0.9rem' }}>
              →
            </span>

            <div
              style={{
                transform: `translateY(${(1 - state.jsIn) * 8}px)`,
              }}
            >
              <NodeCard
                compact
                category="TRANSFORM"
                title="JavaScript"
                summary="normalise host + dedupe"
                status={isCombed ? 'done' : 'idle'}
                statusLabel={isCombed ? `${keptCount} records` : 'waiting'}
              />
            </div>
          </div>

          {/* Raw lines getting combed into calm signal */}
          <div
            tabIndex={0}
            aria-label="Raw and filtered recon output lines"
            style={{
              flex: 1,
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--line)',
              background: 'var(--code-bg)',
              padding: '12px 14px',
              overflowY: 'auto',
              fontFamily: 'var(--font-mono)',
              fontSize: '0.73rem',
              lineHeight: 1.65,
            }}
          >
            {RAW_NOISE_LINES.map((line, i) => {
              const dimmed = !line.keep && state.combedRatio > 0.25;
              return (
                <div
                  key={i}
                  style={{
                    display: 'flex',
                    alignItems: 'baseline',
                    justifyContent: 'space-between',
                    gap: '10px',
                    textDecoration: dimmed ? 'line-through' : 'none',
                    color: dimmed
                      ? 'var(--muted)'
                      : line.keep && isCombed
                        ? 'var(--ok)'
                        : 'var(--code-fg)',
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {line.text}
                  </span>
                  {dimmed && line.reason && (
                    <span style={{ color: 'var(--bad)', fontSize: '0.67rem', flexShrink: 0 }}>
                      {line.reason}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      }
    />
  );
}
