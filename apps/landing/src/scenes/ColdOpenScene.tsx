import { useEffect, useState } from 'react';
import { COLD_OPEN } from '../content';
import { computeColdOpenState } from '../lib/timeline';
import { NodeCard } from '../components/NodeCard';

export interface ColdOpenSceneProps {
  readonly progress: number;
  readonly reducedMotion: boolean;
}

export function ColdOpenScene({ progress, reducedMotion }: ColdOpenSceneProps) {
  // Start at 1 for SSR & initial hydration so HTML matches 100%, then play typing animation on mount
  const [introProgress, setIntroProgress] = useState<number>(1);

  useEffect(() => {
    if (reducedMotion) {
      setIntroProgress(1);
      return;
    }

    let rafId = 0;
    const start = performance.now();
    const duration = 1150;
    setIntroProgress(0.05);

    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      setIntroProgress(0.05 + t * 0.75);
      if (t < 1) {
        rafId = window.requestAnimationFrame(step);
      }
    };

    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [reducedMotion]);

  const effectiveProgress = Math.max(progress, introProgress);
  const state = computeColdOpenState(effectiveProgress, COLD_OPEN.domain);

  return (
    <section
      id="cold-open"
      aria-label="Opening scene"
      className="chapter-section"
      style={{
        minHeight: 'calc(100vh - var(--header-h))',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
      }}
    >
      <div
        className="chapter-container cold-open-grid"
        style={{
          paddingTop: '56px',
          paddingBottom: '56px',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '0px' }}>
          {/* Typing prompt on the night canvas */}
          <div
            style={{
              padding: '14px 20px',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--line)',
              background: 'var(--panel)',
              boxShadow: 'var(--shadow-card)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '12px',
              minWidth: '286px',
            }}
          >
            <span className="mono" style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
              target
            </span>
            <span
              className="mono"
              style={{
                fontSize: 'clamp(1.2rem, 2.4vw, 1.75rem)',
                fontWeight: 500,
                color: 'var(--text)',
                letterSpacing: '-0.01em',
              }}
              aria-label={COLD_OPEN.domain}
            >
              {state.typedDomain || COLD_OPEN.domain}
              <span className="rf-cursor" aria-hidden="true" />
            </span>
          </div>

          {/* Subtle connector from prompt into Target node */}
          <svg
            aria-hidden="true"
            width="24"
            height="30"
            viewBox="0 0 24 30"
            style={{ marginLeft: '36px', opacity: state.nodeOpacity }}
          >
            <line x1="12" y1="0" x2="12" y2="30" stroke="var(--accent)" strokeWidth="1.5" strokeDasharray="3 3" />
          </svg>

          {/* Single Target node materialising on the dot grid */}
          <div
            style={{
              opacity: state.nodeOpacity,
              transform: `translateY(${(1 - state.nodeOpacity) * 10}px)`,
              transition: 'opacity 220ms var(--ease-settle), transform 220ms var(--ease-settle)',
            }}
          >
            <NodeCard
              category="INPUT"
              title="Target"
              summary={COLD_OPEN.domain}
              hasInput={false}
              hasOutput={true}
              status={state.typingComplete ? 'done' : 'running'}
              statusLabel={state.typingComplete ? 'ready' : 'typing'}
              active={state.typingComplete}
            />
          </div>

          {/* Quiet opening question — no product pitch yet */}
          <div
            style={{
              marginTop: '32px',
              opacity: state.questionOpacity,
              transform: `translateY(${(1 - state.questionOpacity) * 10}px)`,
              transition: 'opacity 260ms var(--ease-settle), transform 260ms var(--ease-settle)',
              display: 'flex',
              flexDirection: 'column',
              gap: '20px',
            }}
          >
            <h1 className="display-xl" style={{ maxWidth: '18ch' }}>
              {COLD_OPEN.question}
            </h1>

            <div
              style={{
                opacity: Math.max(0.35, state.cueOpacity),
                display: 'inline-flex',
                alignItems: 'center',
                gap: '10px',
              }}
            >
              <a
                href="#one-word"
                className="mono"
                style={{
                  fontSize: '0.84rem',
                  color: 'var(--muted)',
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '6px 0',
                }}
              >
                <span>{COLD_OPEN.cue}</span>
                <span aria-hidden="true" style={{ color: 'var(--accent)' }}>
                  ↓
                </span>
              </a>
            </div>
          </div>
        </div>

        {/* Quiet unlabelled night-map coordinate horizon on desktop */}
        <div className="cold-open-horizon" aria-hidden="true">
          <svg viewBox="0 0 420 420" style={{ width: '100%', height: '100%', maxWidth: '400px' }}>
            <circle cx="210" cy="210" r="185" fill="none" stroke="var(--line)" strokeWidth="1" strokeDasharray="3 5" />
            <circle cx="210" cy="210" r="120" fill="none" stroke="var(--line)" strokeWidth="1" opacity="0.85" />
            <circle cx="210" cy="210" r="56" fill="none" stroke="var(--accent)" strokeWidth="1.2" opacity="0.45" />
            <line x1="210" y1="18" x2="210" y2="402" stroke="var(--line)" strokeWidth="1" opacity="0.6" />
            <line x1="18" y1="210" x2="402" y2="210" stroke="var(--line)" strokeWidth="1" opacity="0.6" />
            <circle cx="210" cy="210" r="4.5" fill="var(--accent)" />
            <circle cx="294" cy="148" r="2.5" fill="var(--dot)" />
            <circle cx="136" cy="264" r="2.5" fill="var(--dot)" />
            <circle cx="268" cy="296" r="2.5" fill="var(--dot)" />
          </svg>
        </div>
      </div>
    </section>
  );
}
