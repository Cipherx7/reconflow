// SPDX-License-Identifier: AGPL-3.0-only
import { LISTENING } from '../content';
import { LISTENING_SUBDOMAINS } from '../lib/demoData';
import { computeListeningState } from '../lib/timeline';
import { Edge } from '../components/Edge';
import { RiskLegend } from '../components/RiskSymbol';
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
      ariaLabel="The run"
      stageTitle="stage-banded flow · example.com"
      stageMeta={`${shownPoints.length} hosts discovered`}
      height="tall"
      narrative={
        <>
          <div>
            <p className="chapter-kicker">{LISTENING.kicker}</p>
            <h2 className="display-lg">{LISTENING.heading}</h2>
          </div>

          <p className="lead">{LISTENING.body}</p>

          <RiskLegend />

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
          <svg
            viewBox="0 0 600 380"
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label={`Layered left-to-right recon flow mapping ${shownPoints.length} example.com subdomains`}
            style={{ width: '100%', height: '100%' }}
          >
            {/* Subtle stage lane bands */}
            <rect x="6" y="16" width="122" height="336" rx="6" fill="var(--stage-1)" opacity="0.06" />
            <rect x="138" y="16" width="174" height="336" rx="6" fill="var(--stage-2)" opacity="0.06" />
            <rect x="322" y="16" width="146" height="336" rx="6" fill="var(--stage-3)" opacity="0.06" />
            <rect x="478" y="16" width="116" height="336" rx="6" fill="var(--stage-9)" opacity="0.06" />

            <text x="16" y="34" fill="var(--muted)" fontSize="8.5" fontFamily="var(--font-mono)">
              TRIGGER & SCOPE
            </text>
            <text x="148" y="34" fill="var(--muted)" fontSize="8.5" fontFamily="var(--font-mono)">
              SOURCES
            </text>
            <text x="332" y="34" fill="var(--muted)" fontSize="8.5" fontFamily="var(--font-mono)">
              RESOLVE & PROBE
            </text>
            <text x="488" y="34" fill="var(--muted)" fontSize="8.5" fontFamily="var(--font-mono)">
              CHECKS
            </text>

            {/* Edges left-to-right */}
            <Edge x1={116} y1={134} x2={150} y2={106} progress={state.edgeProgress} tone="accent" />
            <Edge x1={116} y1={134} x2={150} y2={200} progress={state.edgeProgress} tone="accent" />
            <Edge x1={116} y1={134} x2={150} y2={292} progress={state.edgeProgress} tone="accent" />
            <Edge x1={296} y1={106} x2={334} y2={186} progress={state.edgeProgress} tone="accent" />
            <Edge x1={296} y1={200} x2={334} y2={186} progress={state.edgeProgress} tone="accent" />
            <Edge x1={296} y1={292} x2={334} y2={186} progress={state.edgeProgress} tone="accent" />
            <Edge x1={454} y1={186} x2={488} y2={186} progress={state.edgeProgress} tone="warn" />

            {/* Column 1: Trigger + Target */}
            <g transform="translate(18, 98)">
              <rect width="98" height="72" rx="7" fill="var(--panel)" stroke="var(--accent)" strokeWidth="1.2" />
              <text x="10" y="18" fill="var(--muted)" fontSize="8" fontFamily="var(--font-mono)">
                INPUT
              </text>
              <text x="10" y="38" fill="var(--text)" fontSize="11.5" fontWeight="600" fontFamily="var(--font-mono)">
                Target
              </text>
              <text x="10" y="54" fill="var(--muted)" fontSize="8.8" fontFamily="var(--font-mono)">
                example.com
              </text>
            </g>

            {/* Column 2: Passive sources (hollow ring = passive) */}
            <g
              style={{
                opacity: state.subfinderIn,
                transform: `translate(150px, ${68 + (1 - state.subfinderIn) * 10}px)`,
              }}
            >
              <rect width="146" height="76" rx="7" fill="var(--panel)" stroke="var(--line-strong)" strokeWidth="1.2" />
              <circle cx="132" cy="15" r="3.5" fill="none" stroke="var(--risk-passive)" strokeWidth="1.5" />
              <text x="10" y="18" fill="var(--muted)" fontSize="8" fontFamily="var(--font-mono)">
                SOURCES
              </text>
              <text x="10" y="38" fill="var(--text)" fontSize="12" fontWeight="600" fontFamily="var(--font-mono)">
                subfinder
              </text>
              <text x="10" y="55" fill="var(--muted)" fontSize="8.8" fontFamily="var(--font-mono)">
                out: domain[]
              </text>
            </g>

            <g
              style={{
                opacity: state.amassIn,
                transform: `translate(150px, ${162 + (1 - state.amassIn) * 10}px)`,
              }}
            >
              <rect width="146" height="76" rx="7" fill="var(--panel)" stroke="var(--line-strong)" strokeWidth="1.2" />
              <circle cx="132" cy="15" r="3.5" fill="none" stroke="var(--risk-passive)" strokeWidth="1.5" />
              <text x="10" y="18" fill="var(--muted)" fontSize="8" fontFamily="var(--font-mono)">
                SOURCES
              </text>
              <text x="10" y="38" fill="var(--text)" fontSize="12" fontWeight="600" fontFamily="var(--font-mono)">
                amass
              </text>
              <text x="10" y="55" fill="var(--muted)" fontSize="8.8" fontFamily="var(--font-mono)">
                out: domain[]
              </text>
            </g>

            <g
              style={{
                opacity: state.amassIn,
                transform: `translate(150px, ${254 + (1 - state.amassIn) * 10}px)`,
              }}
            >
              <rect width="146" height="76" rx="7" fill="var(--panel)" stroke="var(--line-strong)" strokeWidth="1.2" />
              <circle cx="132" cy="15" r="3.5" fill="none" stroke="var(--risk-passive)" strokeWidth="1.5" />
              <text x="10" y="18" fill="var(--muted)" fontSize="8" fontFamily="var(--font-mono)">
                SOURCES · BUILT-IN
              </text>
              <text x="10" y="38" fill="var(--text)" fontSize="12" fontWeight="600" fontFamily="var(--font-mono)">
                crt.sh
              </text>
              <text x="10" y="55" fill="var(--muted)" fontSize="8.8" fontFamily="var(--font-mono)">
                out: domain[]
              </text>
            </g>

            {/* Column 3: Resolve & probe (filled dot = active) */}
            <g transform="translate(334, 146)">
              <rect width="120" height="80" rx="7" fill="var(--panel)" stroke="var(--accent)" strokeWidth="1.2" />
              <circle cx="106" cy="15" r="3.6" fill="var(--risk-active)" />
              <text x="10" y="18" fill="var(--muted)" fontSize="8" fontFamily="var(--font-mono)">
                PROBE
              </text>
              <text x="10" y="39" fill="var(--text)" fontSize="12" fontWeight="600" fontFamily="var(--font-mono)">
                httpx
              </text>
              <text x="10" y="56" fill="var(--muted)" fontSize="8.8" fontFamily="var(--font-mono)">
                out: host[]
              </text>
            </g>

            {/* Column 4: Checks (filled dot = active, amber border = finding) */}
            <g transform="translate(488, 146)">
              <rect width="98" height="80" rx="7" fill="var(--panel)" stroke="var(--warn)" strokeWidth="1.2" />
              <circle cx="84" cy="15" r="3.6" fill="var(--risk-active)" />
              <text x="10" y="18" fill="var(--muted)" fontSize="8" fontFamily="var(--font-mono)">
                CHECKS
              </text>
              <text x="10" y="39" fill="var(--text)" fontSize="12" fontWeight="600" fontFamily="var(--font-mono)">
                nuclei
              </text>
              <text x="10" y="56" fill="var(--warn)" fontSize="8.8" fontFamily="var(--font-mono)">
                1 finding
              </text>
            </g>
          </svg>

          <div
            className="mono"
            style={{
              position: 'absolute',
              left: '14px',
              bottom: '12px',
              padding: '5px 10px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--line)',
              background: 'var(--panel)',
              fontSize: '0.73rem',
              color: 'var(--text)',
            }}
          >
            <span className="tabular" style={{ color: 'var(--accent)', fontWeight: 600 }}>
              {shownPoints.length}
            </span>{' '}
            of {LISTENING_SUBDOMAINS.length} example hosts · masked secrets &amp; tech tags ready
          </div>
        </div>
      }
    />
  );
}
