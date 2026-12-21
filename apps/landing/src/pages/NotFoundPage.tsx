// SPDX-License-Identifier: AGPL-3.0-only
import { LINKS } from '../content';

export function NotFoundPage() {
  return (
    <section aria-label="Page not found" className="chapter-section" style={{ minHeight: '60vh', display: 'flex', alignItems: 'center' }}>
      <div className="chapter-container chapter-band">
        <p className="chapter-kicker">404</p>
        <h1 className="display-xl" style={{ marginBottom: '12px' }}>Page not found.</h1>
        <p className="lead" style={{ marginBottom: '24px' }}>
          That route does not exist on the ReconFlow website. Jump back to the workflow overview, pricing, or documentation.
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
          <a href="/" className="btn btn-primary btn-sm">Back to home</a>
          <a href="/pricing" className="btn btn-sm">Pricing</a>
          <a href="/credits" className="btn btn-sm">Open-source credits</a>
          <a href={LINKS.docsUrl} target="_blank" rel="noopener noreferrer" className="btn btn-sm">Docs</a>
        </div>
      </div>
    </section>
  );
}
