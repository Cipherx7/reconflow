import { LISTENING } from '../content';
import { LISTENING_SUBDOMAINS } from '../lib/demoData';
import { computeListeningState } from '../lib/timeline';
import { Edge } from '../components/Edge';
import { NodeCard } from '../components/NodeCard';
import { StickyStage } from '../components/StickyStage';

export interface ListeningSceneProps {
  readonly progress: number;
}

export function ListeningScene({ progress }: ListeningSceneProps) {
  const state = computeListeningState(progress, LISTENING_SUBDOMAINS.length);
  const shownPoints = LISTENING_SUBDOMAINS.slice(0, state.visibleCount);

  return (
    <StickyStage
      id="listening"
      ariaLabel="Chapter 2: Listening"
      stageTitle="discovery-graph · example.com"
      stageMeta={`${shownPoints.length} subdomains mapped`}
      height="tall"
      narrative={
        <>
          <div>
            <p className="chapter-kicker">{LISTENING.kicker}</p>
            <h2 className="display-lg">{LISTENING.heading}</h2>
          </div>

          <p className="lead">{LISTENING.body}</p>

          <div className="beat-stack">
            {LISTENING.beats.map((beat, idx) => {
              const active = idx === 0 ? progress < 0.55 : progress >= 0.55;
              return (
                <div key={beat.title} className={`beat-block ${active ? 'beat-block--active' : ''}`}>
                  <h3>{beat.title}</h3>
                  <p>{beat.text}</p>
                </div>
              );
            })}
          </div>

          <p className="open-question">{LISTENING.openQuestion}</p>
        </>
      }
      stage={
        <div
          style={{
            position: 'relative',
            width: '100%',
            height: '100%',
            padding: '16px',
            overflow: 'hidden',
          }}
        >
          {/* SVG connections and subdomain star-field */}
          <svg
            viewBox="0 0 580 380"
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label={`Discovery graph mapping ${shownPoints.length} example.com subdomains`}
            style={{ width: '100%', height: '100%' }}
          >
            {/* Target -> subfinder & amass */}
            <Edge x1={120} y1={188} x2={174} y2={114} progress={state.edgeProgress} tone="accent" />
            <Edge x1={120} y1={188} x2={174} y2={264} progress={state.edgeProgress} tone="accent" />

            {/* Lines from listeners to each discovered subdomain point */}
            {shownPoints.map((pt) => {
              const fromY = pt.source === 'subfinder' ? 114 : 264;
              return (
                <g key={pt.id}>
                  <line
                    x1={312}
                    y1={fromY}
                    x2={pt.x}
                    y2={pt.y}
                    stroke="var(--line-strong)"
                    strokeWidth={1}
                    opacity={0.72}
                  />
                  <circle cx={pt.x} cy={pt.y} r={3.4} fill="var(--accent)" />
                  <text
                    x={pt.x + 7}
                    y={pt.y + 3}
                    fill="var(--text)"
                    fontSize="10.5"
                    fontFamily="var(--font-mono)"
                  >
                    {pt.host.replace('.example.com', '')}
                  </text>
                </g>
              );
            })}

            {/* Foreign-free clean SVG representation of Target, subfinder, amass for crisp scaling across all screen widths */}
            <g transform="translate(14, 152)">
              <rect width="106" height="72" rx="7" fill="var(--panel)" stroke="var(--accent)" strokeWidth="1.2" />
              <text x="10" y="18" fill="var(--muted)" fontSize="8.5" fontFamily="var(--font-mono)">
                INPUT
              </text>
              <text x="10" y="38" fill="var(--text)" fontSize="12" fontWeight="600" fontFamily="var(--font-mono)">
                Target
              </text>
              <text x="10" y="55" fill="var(--muted)" fontSize="9.5" fontFamily="var(--font-mono)">
                example.com
              </text>
            </g>

            <g
              transform={`translate(174, 72)`}
              style={{
                opacity: state.subfinderIn,
                transform: `translate(174px, ${72 + (1 - state.subfinderIn) * 14}px)`,
              }}
            >
              <rect width="138" height="84" rx="7" fill="var(--panel)" stroke="var(--line-strong)" strokeWidth="1.2" />
              <text x="10" y="18" fill="var(--muted)" fontSize="8.5" fontFamily="var(--font-mono)">
                DISCOVERY
              </text>
              <text x="10" y="38" fill="var(--text)" fontSize="12" fontWeight="600" fontFamily="var(--font-mono)">
                subfinder
              </text>
              <text x="10" y="54" fill="var(--muted)" fontSize="9.5" fontFamily="var(--font-mono)">
                -silent -all
              </text>
              <rect x="10" y="61" width="60" height="15" rx="3" fill="var(--bg)" stroke="var(--line)" />
              <text x="15" y="72" fill="var(--muted)" fontSize="8.5" fontFamily="var(--font-mono)">
                your-vps
              </text>
            </g>

            <g
              transform={`translate(174, 222)`}
              style={{
                opacity: state.amassIn,
                transform: `translate(174px, ${222 + (1 - state.amassIn) * 14}px)`,
              }}
            >
              <rect width="138" height="84" rx="7" fill="var(--panel)" stroke="var(--line-strong)" strokeWidth="1.2" />
              <text x="10" y="18" fill="var(--muted)" fontSize="8.5" fontFamily="var(--font-mono)">
                DISCOVERY
              </text>
              <text x="10" y="38" fill="var(--text)" fontSize="12" fontWeight="600" fontFamily="var(--font-mono)">
                amass
              </text>
              <text x="10" y="54" fill="var(--muted)" fontSize="9.5" fontFamily="var(--font-mono)">
                enum -passive
              </text>
              <rect x="10" y="61" width="60" height="15" rx="3" fill="var(--bg)" stroke="var(--line)" />
              <text x="15" y="72" fill="var(--muted)" fontSize="8.5" fontFamily="var(--font-mono)">
                your-vps
              </text>
            </g>
          </svg>

          {/* Bottom live counter computed directly from rendered points */}
          <div
            style={{
              position: 'absolute',
              left: '14px',
              bottom: '12px',
              padding: '6px 10px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--line)',
              background: 'var(--panel)',
              fontFamily: 'var(--font-mono)',
              fontSize: '0.74rem',
              color: 'var(--text)',
            }}
          >
            <span className="tabular" style={{ color: 'var(--accent)', fontWeight: 600 }}>
              {shownPoints.length}
            </span>{' '}
            of {LISTENING_SUBDOMAINS.length} example hosts discovered
          </div>
        </div>
      }
    />
  );
}
