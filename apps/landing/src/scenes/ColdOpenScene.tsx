// SPDX-License-Identifier: AGPL-3.0-only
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
  const [selectedTrigger, setSelectedTrigger] = useState<(typeof COLD_OPEN.triggers)[number]>('Manual');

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
          paddingTop: '48px',
          paddingBottom: '56px',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '0px' }}>
          {/* Trigger selector — every workflow starts from a trigger */}
          <div
            role="tablist"
            aria-label="Workflow trigger type"
            className="trigger-tab-strip"
          >
            {COLD_OPEN.triggers.map((trig) => (
              <button
                key={trig}
                type="button"
                role="tab"
                aria-selected={selectedTrigger === trig}
                onClick={() => setSelectedTrigger(trig)}
                className={`trigger-tab mono ${selectedTrigger === trig ? 'trigger-tab--active' : ''}`}
              >
                {trig}
              </button>
            ))}
          </div>

          {/* Horizontal Trigger -> Target flow on the dot grid */}
          <div className="cold-open-flow">
            <NodeCard
              compact
              category="TRIGGER"
              title={`${selectedTrigger} trigger`}
              summary={
                selectedTrigger === 'Schedule'
                  ? '30-day signed grant'
                  : selectedTrigger === 'Webhook'
                    ? 'HMAC-SHA256 verified'
                    : selectedTrigger === 'Telegram'
                      ? 'BotFather + allowlist'
                      : 'on-demand start'
              }
              hasInput={false}
              hasOutput={true}
              status="done"
              statusLabel="ready"
            />

            <svg
              aria-hidden="true"
              className="cold-open-connector"
              width="36"
              height="24"
              viewBox="0 0 36 24"
              style={{ opacity: state.nodeOpacity }}
            >
              <line x1="0" y1="12" x2="30" y2="12" stroke="var(--accent)" strokeWidth="1.5" />
              <polyline points="26,7 32,12 26,17" fill="none" stroke="var(--accent)" strokeWidth="1.5" />
            </svg>

            <div
              style={{
                opacity: state.nodeOpacity,
                transform: `translateY(${(1 - state.nodeOpacity) * 8}px)`,
                transition: 'opacity 220ms var(--ease-settle), transform 220ms var(--ease-settle)',
              }}
            >
              <NodeCard
                compact
                category="INPUT"
                title="Target"
                summary={state.typedDomain || COLD_OPEN.domain}
                hasInput={true}
                hasOutput={true}
                status={state.typingComplete ? 'done' : 'running'}
                statusLabel={state.typingComplete ? 'scoped' : 'typing'}
                active={state.typingComplete}
              />
            </div>
          </div>

          {/* Quiet opening question */}
          <div
            style={{
              marginTop: '32px',
              opacity: state.questionOpacity,
              transform: `translateY(${(1 - state.questionOpacity) * 10}px)`,
              transition: 'opacity 260ms var(--ease-settle), transform 260ms var(--ease-settle)',
              display: 'flex',
              flexDirection: 'column',
              gap: '16px',
            }}
          >
            <h1 className="display-xl" style={{ maxWidth: '18ch' }}>
              {COLD_OPEN.question}
            </h1>
            <p className="lead" style={{ maxWidth: '52ch', color: 'var(--muted)' }}>
              {COLD_OPEN.subline}
            </p>

            <div
              style={{
                opacity: Math.max(0.4, state.cueOpacity),
                display: 'inline-flex',
                alignItems: 'center',
                gap: '16px',
                flexWrap: 'wrap',
              }}
            >
              <a
                href="#listening"
                className="mono"
                style={{
                  fontSize: '0.84rem',
                  color: 'var(--text)',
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
          <svg viewBox="0 0 420 420" style={{ width: '100%', height: '100%', maxWidth: '390px' }}>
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
