import { useState } from 'react';
import { CONTROL } from '../content';

export function ControlScene() {
  const [retried, setRetried] = useState(false);

  return (
    <section id="control" aria-label="Chapter 9: Control" className="chapter-section">
      <div className="chapter-container chapter-band">
        <div style={{ maxWidth: '680px', marginBottom: '28px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <p className="chapter-kicker">{CONTROL.kicker}</p>
          <h2 className="display-lg">{CONTROL.heading}</h2>
          <p className="lead">{CONTROL.body}</p>
        </div>

        {/* Calm workspace run overview */}
        <div
          style={{
            border: '1px solid var(--line)',
            borderRadius: 'var(--radius-lg)',
            background: 'var(--panel)',
            boxShadow: 'var(--shadow-stage)',
            overflow: 'hidden',
            marginBottom: '24px',
          }}
        >
          <div className="stage-topbar">
            <span>workspace-runs · example overview</span>
            <span>3 workflows</span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {CONTROL.workflows.map((wf, idx) => {
              const isFailedCard = wf.status === 'failed';
              const effectiveStatus = isFailedCard && retried ? 'running' : wf.status;
              const effectiveProgress = isFailedCard && retried ? 64 : wf.progress;
              const barColor =
                effectiveStatus === 'failed'
                  ? 'var(--bad)'
                  : effectiveStatus === 'scheduled'
                    ? 'var(--ok)'
                    : 'var(--accent)';

              return (
                <div
                  key={wf.name}
                  className="control-run-row"
                  style={{
                    borderBottom: idx < CONTROL.workflows.length - 1 ? '1px solid var(--line)' : 0,
                  }}
                >
                  <div>
                    <div className="mono" style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--text)' }}>
                      {wf.name}
                    </div>
                    <div className="mono" style={{ fontSize: '0.74rem', color: 'var(--muted)', marginTop: '3px' }}>
                      {isFailedCard && retried
                        ? 'Resumed from amass on your-vps · previous subfinder output reused'
                        : wf.detail}
                    </div>
                  </div>

                  <div>
                    <div
                      className="mono"
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: '0.72rem',
                        color: 'var(--muted)',
                        marginBottom: '6px',
                      }}
                    >
                      <span>{wf.schedule}</span>
                      <span className="tabular" style={{ color: barColor }}>
                        {effectiveStatus} · {effectiveProgress}%
                      </span>
                    </div>
                    <div style={{ height: '4px', background: 'var(--line)', borderRadius: '2px', overflow: 'hidden' }}>
                      <div
                        style={{
                          height: '100%',
                          width: '100%',
                          background: barColor,
                          transformOrigin: 'left center',
                          transform: `scaleX(${effectiveProgress / 100})`,
                          transition: 'transform 260ms var(--ease-settle)',
                        }}
                      />
                    </div>
                  </div>

                  <div style={{ justifySelf: 'end' }}>
                    {isFailedCard ? (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setRetried((v) => !v)}
                      >
                        {retried ? 'Reset demo state' : wf.actionLabel}
                      </button>
                    ) : (
                      <span className="mono" style={{ fontSize: '0.74rem', color: 'var(--muted)' }}>
                        {effectiveStatus === 'scheduled' ? 'diff ready' : 'streaming'}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Three calm control moments */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
            gap: '18px',
          }}
        >
          {CONTROL.moments.map((moment, idx) => (
            <article
              key={moment.title}
              style={{
                padding: '20px',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--line)',
                background: 'var(--panel)',
              }}
            >
              <div className="mono" style={{ fontSize: '0.72rem', color: 'var(--muted)', marginBottom: '6px' }}>
                0{idx + 1}
              </div>
              <h3 className="display-md" style={{ fontSize: '1.1rem', marginBottom: '8px' }}>
                {moment.title}
              </h3>
              <p className="body-copy" style={{ fontSize: '0.88rem' }}>
                {moment.text}
              </p>
            </article>
          ))}
        </div>

        <p className="open-question">{CONTROL.openQuestion}</p>
      </div>
    </section>
  );
}
