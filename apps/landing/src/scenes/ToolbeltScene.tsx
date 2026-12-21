// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { CATALOG, TOOLBELT } from '../content';
import { RiskLegend, RiskSymbol } from '../components/RiskSymbol';

export interface ToolbeltSceneProps {
  readonly progress?: number;
}

export function ToolbeltScene(_props: ToolbeltSceneProps) {
  const categories = CATALOG.categories;
  const [selectedCategory, setSelectedCategory] = useState<string>(categories[0]?.name ?? 'Sources');
  const activeCat = categories.find((c) => c.name === selectedCategory) ?? categories[0]!;

  return (
    <section id="toolbelt" aria-label="Tool library" className="chapter-section">
      <div className="chapter-container chapter-band">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'flex-end',
            justifyContent: 'space-between',
            gap: '20px',
            marginBottom: '24px',
          }}
        >
          <div style={{ maxWidth: '680px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <p className="chapter-kicker">{TOOLBELT.kicker}</p>
            <h2 className="display-lg">{TOOLBELT.heading}</h2>
            <p className="lead">{TOOLBELT.body}</p>
          </div>
          <RiskLegend />
        </div>

        {/* Category tabs — generated strictly from manifests */}
        <div className="category-tab-bar" role="tablist" aria-label="Tool categories">
          {categories.map((cat) => {
            const active = cat.name === activeCat.name;
            return (
              <button
                key={cat.name}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSelectedCategory(cat.name)}
                className={`category-tab mono ${active ? 'category-tab--active' : ''}`}
              >
                {cat.name} <span className="tabular" style={{ opacity: 0.7 }}>{cat.tools.length}</span>
              </button>
            );
          })}
        </div>

        {/* Active category table */}
        <div
          style={{
            border: '1px solid var(--line)',
            borderRadius: 'var(--radius-lg)',
            background: 'var(--panel)',
            overflow: 'hidden',
            marginTop: '16px',
          }}
        >
          <div className="rf-table-wrap">
            <table className="rf-table rf-table--stack">
              <thead>
                <tr>
                  <th>Node</th>
                  <th>Risk</th>
                  <th>Output type</th>
                  <th>Options</th>
                  <th>License / Policy</th>
                </tr>
              </thead>
              <tbody>
                {activeCat.tools.map((tool) => (
                  <tr key={tool.id}>
                    <td data-label="Node">
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                        <a
                          href={tool.manDocUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mono"
                          style={{ fontWeight: 600, color: 'var(--text)', textDecoration: 'none' }}
                        >
                          {tool.label}
                          {tool.comingSoon ? ' ' : ''}
                        </a>
                        <span style={{ fontSize: '0.8rem', color: 'var(--muted)' }}>
                          {tool.description}
                        </span>
                      </div>
                    </td>
                    <td data-label="Risk" className="mono" style={{ whiteSpace: 'nowrap' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        <RiskSymbol risk={tool.riskClass} />
                        <span>{tool.riskClass === 'none' ? 'local' : tool.riskClass}</span>
                      </span>
                    </td>
                    <td data-label="Output" className="mono" style={{ color: 'var(--accent)', whiteSpace: 'nowrap' }}>
                      {tool.outputItemType ?? 'sink'}
                    </td>
                    <td data-label="Options" className="mono tabular" style={{ whiteSpace: 'nowrap', color: 'var(--muted)' }}>
                      {tool.optionCount} validated
                    </td>
                    <td data-label="License" className="mono" style={{ fontSize: '0.76rem', color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                      {tool.comingSoon
                        ? 'Coming soon'
                        : tool.license
                          ? `${tool.license}${tool.redistribution === 'downloaded-at-install' ? ' · install' : ''}`
                          : 'built-in'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <p className="open-question">{TOOLBELT.openQuestion}</p>
      </div>
    </section>
  );
}
