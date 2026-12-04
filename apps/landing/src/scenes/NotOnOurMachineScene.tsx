import { REMOTE_CHAPTER } from '../content';
import { computeRemoteState } from '../lib/timeline';
import { CopyBlock } from '../components/CopyBlock';
import { Edge } from '../components/Edge';
import { NodeCard } from '../components/NodeCard';
import { StickyStage } from '../components/StickyStage';

export interface NotOnOurMachineSceneProps {
  readonly progress: number;
}

export function NotOnOurMachineScene({ progress }: NotOnOurMachineSceneProps) {
  const state = computeRemoteState(progress, REMOTE_CHAPTER.installCommand.length);
  const typedCmd =
    state.typedChars > 0
      ? REMOTE_CHAPTER.installCommand.slice(0, state.typedChars)
      : REMOTE_CHAPTER.installCommand.slice(0, 28);

  return (
    <StickyStage
      id="not-on-our-machine"
      ariaLabel="Chapter 5: Not on our machine"
      stageTitle="execution-boundary · browser -> relay -> your-vps"
      stageMeta={state.vpsLit ? 'agent connected' : 'waiting for server'}
      height="tall"
      narrative={
        <>
          <div>
            <p className="chapter-kicker">{REMOTE_CHAPTER.kicker}</p>
            <h2 className="display-lg">{REMOTE_CHAPTER.heading}</h2>
          </div>

          <p className="lead">{REMOTE_CHAPTER.body}</p>

          <CopyBlock label="Linux / WSL2 agent install (example token)" code={REMOTE_CHAPTER.installCommand} />

          <details
            style={{
              border: '1px solid var(--line)',
              borderRadius: 'var(--radius-md)',
              background: 'var(--panel)',
              padding: '12px 16px',
            }}
          >
            <summary
              style={{
                cursor: 'pointer',
                fontWeight: 500,
                color: 'var(--accent)',
                fontSize: '0.92rem',
              }}
            >
              {REMOTE_CHAPTER.safetyLinkLabel}
            </summary>
            <ul
              style={{
                margin: '12px 0 0 0',
                paddingLeft: '18px',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
                fontSize: '0.87rem',
                color: 'var(--muted)',
                lineHeight: 1.55,
              }}
            >
              {REMOTE_CHAPTER.safetySummary.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </details>

          <p className="open-question">{REMOTE_CHAPTER.openQuestion}</p>
        </>
      }
      stage={
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            height: '100%',
            padding: '22px',
            gap: '18px',
          }}
        >
          {/* Visual bridge from canvas node to your-vps */}
          <div
            className="remote-bridge-grid"
            style={{
              position: 'relative',
              marginTop: '12px',
            }}
          >
            <NodeCard
              compact
              category="DISCOVERY"
              title="subfinder"
              summary="-silent -all"
              server="your-vps"
              status={state.vpsLit ? 'running' : 'idle'}
              statusLabel={state.vpsLit ? 'signed job' : 'queued'}
              style={{ width: '100%' }}
            />

            <div className="remote-bridge-edge" style={{ position: 'relative', height: '72px' }}>
              <svg
                aria-hidden="true"
                viewBox="0 0 180 72"
                preserveAspectRatio="none"
                style={{ width: '100%', height: '100%', overflow: 'visible' }}
              >
                <Edge
                  x1={0}
                  y1={36}
                  x2={180}
                  y2={36}
                  progress={Math.max(0.35, state.lineProgress)}
                  tone="accent"
                  showPacket={state.signatureProgress > 0.1}
                  packetT={state.signatureProgress}
                />
              </svg>
              <div
                className="mono"
                style={{
                  position: 'absolute',
                  top: '2px',
                  left: '50%',
                  transform: 'translateX(-50%)',
                  fontSize: '0.68rem',
                  padding: '2px 7px',
                  borderRadius: '3px',
                  border: '1px solid var(--accent)',
                  background: 'var(--panel)',
                  color: 'var(--accent)',
                  whiteSpace: 'nowrap',
                  opacity: Math.max(0.75, state.signatureProgress),
                }}
              >
                Ed25519 signed
              </div>
            </div>

            {/* Machine box: your-vps */}
            <div
              style={{
                padding: '14px 16px',
                borderRadius: 'var(--radius-md)',
                border: `1.5px solid ${state.vpsLit ? 'var(--ok)' : 'var(--line-strong)'}`,
                background: 'var(--panel)',
                boxShadow: 'var(--shadow-card)',
                transition: 'border-color 220ms var(--ease-settle)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: '6px',
                }}
              >
                <span className="mono" style={{ fontSize: '0.68rem', color: 'var(--muted)' }}>
                  YOUR SERVER · LINUX / WSL2
                </span>
                <span
                  className="mono"
                  style={{ fontSize: '0.68rem', color: state.vpsLit ? 'var(--ok)' : 'var(--muted)' }}
                >
                  {state.vpsLit ? 'online' : 'standby'}
                </span>
              </div>
              <div className="mono" style={{ fontSize: '0.95rem', fontWeight: 600, color: 'var(--text)' }}>
                your-vps
              </div>
              <div className="mono" style={{ fontSize: '0.72rem', color: 'var(--muted)', marginTop: '4px' }}>
                outbound-only agent · allowlisted binaries
              </div>
            </div>
          </div>

          {/* Typing terminal box for one-time install command */}
          <div
            style={{
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--line)',
              background: 'var(--code-bg)',
              overflow: 'hidden',
            }}
          >
            <div
              className="mono"
              style={{
                padding: '7px 12px',
                borderBottom: '1px solid var(--line)',
                background: 'var(--panel)',
                fontSize: '0.7rem',
                color: 'var(--muted)',
                display: 'flex',
                justifyContent: 'space-between',
              }}
            >
              <span>ssh you@your-vps</span>
              <span>{REMOTE_CHAPTER.installCaption}</span>
            </div>
            <div
              className="mono"
              style={{
                padding: '14px 16px',
                fontSize: '0.77rem',
                lineHeight: 1.6,
                color: 'var(--code-fg)',
                wordBreak: 'break-all',
              }}
            >
              <span style={{ color: 'var(--ok)' }}>$ </span>
              {typedCmd}
              <span className="rf-cursor" aria-hidden="true" />
            </div>
          </div>

          <p className="mono" style={{ margin: 0, fontSize: '0.74rem', color: 'var(--muted)' }}>
            {REMOTE_CHAPTER.signatureNote}
          </p>
        </div>
      }
    />
  );
}
