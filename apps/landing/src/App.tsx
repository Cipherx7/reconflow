// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState } from 'react';
import { CATALOG_STATS, FOOTER, LINKS, SITE } from './content';
import { useScrollProgress } from './lib/useScrollProgress';
import { ChapterRail } from './components/ChapterRail';
import { CreditsPage } from './pages/CreditsPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { CloseScene } from './scenes/CloseScene';
import { ColdOpenScene } from './scenes/ColdOpenScene';
import { ControlScene } from './scenes/ControlScene';
import { ListeningScene } from './scenes/ListeningScene';
import { NoiseScene } from './scenes/NoiseScene';
import { NotOnOurMachineScene } from './scenes/NotOnOurMachineScene';
import { OneWordScene } from './scenes/OneWordScene';
import { OpenSourceScene } from './scenes/OpenSourceScene';
import { PricingSection } from './scenes/PricingSection';
import { TableScene } from './scenes/TableScene';
import { TemplatesScene } from './scenes/TemplatesScene';
import { ToolbeltScene } from './scenes/ToolbeltScene';
import { TriggersScene } from './scenes/TriggersScene';
import { TrustScene } from './scenes/TrustScene';
import { TryItScene } from './scenes/TryItScene';

type Theme = 'dark' | 'light';
export type RoutePath = '/' | '/pricing' | '/credits' | '/404';

export function resolveRoute(pathname: string): RoutePath {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/' || clean === '/index.html') return '/';
  if (clean === '/pricing') return '/pricing';
  if (clean === '/credits') return '/credits';
  return '/404';
}

export function App({ initialPath = '/' }: { initialPath?: string }) {
  const route = resolveRoute(
    typeof window !== 'undefined' ? window.location.pathname : initialPath,
  );
  const { progressByChapter, activeChapter, reducedMotion } = useScrollProgress();
  const [theme, setTheme] = useState<Theme>('dark');
  const themeHydratedRef = useRef(false);

  useEffect(() => {
    const attr = document.documentElement.getAttribute('data-theme');
    if (attr === 'light' || attr === 'dark') {
      setTheme(attr);
    }
    themeHydratedRef.current = true;
  }, []);

  useEffect(() => {
    if (!themeHydratedRef.current) return;
    document.documentElement.setAttribute('data-theme', theme);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#0C1218' : '#F3F5F7');
    }
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => {
      const next: Theme = prev === 'dark' ? 'light' : 'dark';
      try {
        window.localStorage.setItem('rf-landing-theme', next);
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  return (
    <>
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>

      <header className="site-header">
        <div className="header-inner">
          <a href="/" className="brand-lockup" aria-label="ReconFlow home">
            <span className="brand-name-row">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle cx="5" cy="12" r="2.6" fill="var(--accent)" />
                <circle cx="19" cy="6.5" r="2.2" fill="var(--text)" />
                <circle cx="19" cy="17.5" r="2.2" fill="var(--warn)" />
                <path
                  d="M7.6 12 C11.5 12 12.5 6.5 16.8 6.5 M7.6 12 C11.5 12 12.5 17.5 16.8 17.5"
                  stroke="var(--accent)"
                  strokeWidth="1.5"
                />
              </svg>
              <span className="brand-name">{SITE.name}</span>
            </span>
          </a>

          <nav className="header-nav" aria-label="Primary navigation">
            {SITE.nav.map((item) => (
              <a
                key={item.label}
                href={item.href}
                {...('external' in item && item.external
                  ? { target: '_blank', rel: 'noopener noreferrer' }
                  : {})}
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="header-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm mono"
              onClick={toggleTheme}
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              data-testid="theme-toggle"
            >
              {theme === 'dark' ? 'Light' : 'Dark'}
            </button>

            <a
              href={LINKS.appUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-primary btn-sm"
            >
              {SITE.ctaOpen}
            </a>
          </div>
        </div>
      </header>

      {route === '/' && <ChapterRail activeChapter={activeChapter} />}

      <main id="main-content" className="page-main">
        {route === '/' && (
          <>
            <ColdOpenScene progress={progressByChapter['cold-open']} reducedMotion={reducedMotion} />
            <OneWordScene progress={progressByChapter['one-word']} />
            <ListeningScene progress={progressByChapter.listening} />
            <NoiseScene progress={progressByChapter.noise} />
            <TableScene progress={progressByChapter.table} />
            <NotOnOurMachineScene progress={progressByChapter['not-on-our-machine']} />
            <TryItScene reducedMotion={reducedMotion} />
            <ToolbeltScene progress={progressByChapter.toolbelt} />
            <TemplatesScene />
            <ControlScene />
            <TriggersScene />
            <TrustScene />
            <OpenSourceScene />
            <PricingSection fullPage={false} />
            <CloseScene />
          </>
        )}
        {route === '/pricing' && <PricingSection fullPage={true} />}
        {route === '/credits' && <CreditsPage />}
        {route === '/404' && <NotFoundPage />}
      </main>

      <footer className="site-footer">
        <div className="chapter-container">
          <div className="footer-grid">
            <div>
              <div className="brand-name" style={{ marginBottom: '6px' }}>
                {SITE.name}
              </div>
              <p style={{ margin: '0 0 12px 0', fontSize: '0.86rem', color: 'var(--muted)', maxWidth: '30ch' }}>
                Visual recon workflows ({CATALOG_STATS.toolCount} nodes, {CATALOG_STATS.templateCount} templates). Tools execute on your own infrastructure.
              </p>
              <p className="mono" style={{ margin: 0, fontSize: '0.75rem', color: 'var(--text)' }}>
                {FOOTER.privacyNote}
              </p>
            </div>

            <div>
              <h2 className="footer-heading">Product</h2>
              <ul className="footer-list">
                <li><a href={LINKS.appUrl} target="_blank" rel="noopener noreferrer">{SITE.ctaOpen}</a></li>
                <li><a href="/pricing">Pricing</a></li>
                <li><a href="/#toolbelt">Tool library ({CATALOG_STATS.toolCount})</a></li>
                <li><a href="/#templates">Templates ({CATALOG_STATS.templateCount})</a></li>
                <li><a href={LINKS.docsUrl} target="_blank" rel="noopener noreferrer">Docs</a></li>
              </ul>
            </div>

            <div>
              <h2 className="footer-heading">Open Source</h2>
              <ul className="footer-list">
                <li><a href={LINKS.repoUrl} target="_blank" rel="noopener noreferrer">GitHub repository</a></li>
                <li><a href={LINKS.licenseUrl} target="_blank" rel="noopener noreferrer">{FOOTER.licenseLabel}</a></li>
                <li><a href={LINKS.licensingGuideUrl} target="_blank" rel="noopener noreferrer">LICENSING.md</a></li>
                <li><a href={LINKS.contributingUrl} target="_blank" rel="noopener noreferrer">Contributing</a></li>
                <li><a href={LINKS.claUrl} target="_blank" rel="noopener noreferrer">CLA</a></li>
                <li><a href={LINKS.trademarkUrl} target="_blank" rel="noopener noreferrer">Trademark</a></li>
                <li><a href="/credits">Open-source credits</a></li>
              </ul>
            </div>

            <div>
              <h2 className="footer-heading">Security &amp; Legal</h2>
              <ul className="footer-list">
                <li><a href={LINKS.acceptableUseUrl} target="_blank" rel="noopener noreferrer">Acceptable Use</a></li>
                <li><a href={LINKS.securityUrl} target="_blank" rel="noopener noreferrer">Security Policy</a></li>
                <li><a href={LINKS.privacyUrl} target="_blank" rel="noopener noreferrer">Privacy</a></li>
                <li><a href="/.well-known/security.txt">security.txt</a></li>
                <li className="mono" style={{ fontSize: '0.76rem', color: 'var(--muted)' }}>
                  {FOOTER.securityContact}
                </li>
              </ul>
            </div>
          </div>

          <div className="footer-bottom">
            <span>{FOOTER.toolCreditsNote}</span>
            <span className="mono">v{CATALOG_STATS.version} · {CATALOG_STATS.license} · RFC 2606 example domains only.</span>
          </div>
        </div>
      </footer>
    </>
  );
}
