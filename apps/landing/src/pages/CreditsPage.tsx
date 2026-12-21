// SPDX-License-Identifier: AGPL-3.0-only
import { CATALOG, LINKS } from '../content';

export function CreditsPage() {
  return (
    <section aria-label="Open-source credits and tool licenses" className="chapter-section">
      <div className="chapter-container chapter-band">
        <div style={{ maxWidth: '720px', marginBottom: '32px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <p className="chapter-kicker">Open-source attribution</p>
          <h1 className="display-xl">Open-source credits &amp; tool licenses</h1>
          <p className="lead">
            ReconFlow stands on the work of open-source maintainers. Core code is licensed under{' '}
            <code className="mono">{CATALOG.license}</code>. External CLI tools remain independent projects with their own licenses.
          </p>
        </div>

        <h2 className="display-md" style={{ marginBottom: '12px' }}>Application libraries</h2>
        <div
          style={{
            border: '1px solid var(--line)',
            borderRadius: 'var(--radius-lg)',
            background: 'var(--panel)',
            overflow: 'hidden',
            marginBottom: '40px',
          }}
        >
          <div className="rf-table-wrap">
            <table className="rf-table rf-table--stack">
              <thead>
                <tr>
                  <th>Library</th>
                  <th>License</th>
                  <th>Role</th>
                </tr>
              </thead>
              <tbody>
                {CATALOG.openSourceCredits.map((lib) => (
                  <tr key={lib.pkg}>
                    <td data-label="Library">
                      <a href={lib.url} target="_blank" rel="noopener noreferrer" className="mono" style={{ fontWeight: 600 }}>
                        {lib.name}
                      </a>
                    </td>
                    <td data-label="License" className="mono">{lib.license}</td>
                    <td data-label="Role" style={{ color: 'var(--muted)' }}>{lib.role}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <h2 className="display-md" style={{ marginBottom: '12px' }}>
          Reconnaissance CLI tool licenses ({CATALOG.toolLicenses.length})
        </h2>
        <p className="body-copy" style={{ marginBottom: '16px', maxWidth: '68ch' }}>
          Tools marked <code className="mono">downloaded-at-install</code> (including copyleft tools and Nmap under NPSL) are installed directly from upstream on your own server — never redistributed inside commercial images.
        </p>
        <div
          style={{
            border: '1px solid var(--line)',
            borderRadius: 'var(--radius-lg)',
            background: 'var(--panel)',
            overflow: 'hidden',
          }}
        >
          <div className="rf-table-wrap">
            <table className="rf-table rf-table--stack">
              <thead>
                <tr>
                  <th>Tool</th>
                  <th>License</th>
                  <th>Redistribution</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                {CATALOG.toolLicenses.map((t) => (
                  <tr key={t.tool}>
                    <td data-label="Tool" className="mono" style={{ fontWeight: 600 }}>{t.tool}</td>
                    <td data-label="License" className="mono">
                      <a href={t.licenseUrl} target="_blank" rel="noopener noreferrer">
                        {t.license}
                      </a>
                    </td>
                    <td data-label="Policy" className="mono" style={{ color: t.commercialFlag ? 'var(--warn)' : 'var(--ok)' }}>
                      {t.redistribution}
                    </td>
                    <td data-label="Note" style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>
                      {t.flagReason ?? 'Permissive — safe to bundle.'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div style={{ marginTop: '28px', display: 'flex', gap: '14px', flexWrap: 'wrap' }}>
          <a href="/" className="btn btn-sm">Back to home</a>
          <a href={LINKS.repoUrl} target="_blank" rel="noopener noreferrer" className="btn btn-sm">View repository</a>
        </div>
      </div>
    </section>
  );
}
