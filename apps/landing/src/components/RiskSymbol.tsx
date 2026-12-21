// SPDX-License-Identifier: AGPL-3.0-only
/* Risk indicator symbols matching src/components/RiskBadge.tsx exactly:
 *   passive     -> hollow ring (sky blue)
 *   active*     -> filled dot  (amber)
 *   third-party -> diamond     (violet)
 *   none        -> omitted
 */

export type LandingRiskClass = 'none' | 'passive' | 'active-light' | 'active' | 'third-party-probe';

export function RiskSymbol({ risk, size = 10 }: { risk: LandingRiskClass | string; size?: number }) {
  if (risk === 'none') return null;

  if (risk === 'passive') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 10 10"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <circle cx="5" cy="5" r="3.5" stroke="var(--risk-passive)" strokeWidth="1.6" />
      </svg>
    );
  }

  if (risk === 'third-party-probe') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 10 10"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <polygon points="5,1 9,5 5,9 1,5" fill="var(--risk-third-party)" />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 10 10"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <circle cx="5" cy="5" r="3.6" fill="var(--risk-active)" />
    </svg>
  );
}

export function RiskLegend() {
  return (
    <div
      className="mono risk-legend"
      role="note"
      aria-label="Risk indicator legend"
    >
      <span className="risk-legend-item">
        <RiskSymbol risk="passive" />
        <span>passive</span>
      </span>
      <span aria-hidden="true" className="risk-legend-sep">·</span>
      <span className="risk-legend-item">
        <RiskSymbol risk="active" />
        <span>active</span>
      </span>
      <span aria-hidden="true" className="risk-legend-sep">·</span>
      <span className="risk-legend-item">
        <RiskSymbol risk="third-party-probe" />
        <span>third-party</span>
      </span>
    </div>
  );
}
