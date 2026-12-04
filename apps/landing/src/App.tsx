import { useEffect, useState } from 'react';
import { FOOTER, LINKS, SITE, TOOLBELT } from './content';
import { useScrollProgress } from './lib/useScrollProgress';
import { ChapterRail } from './components/ChapterRail';
import { CloseScene } from './scenes/CloseScene';
import { ColdOpenScene } from './scenes/ColdOpenScene';
import { ControlScene } from './scenes/ControlScene';
import { ListeningScene } from './scenes/ListeningScene';
import { NoiseScene } from './scenes/NoiseScene';
import { NotOnOurMachineScene } from './scenes/NotOnOurMachineScene';
import { OneWordScene } from './scenes/OneWordScene';
import { OsintScene } from './scenes/OsintScene';
import { TableScene } from './scenes/TableScene';
import { ToolbeltScene } from './scenes/ToolbeltScene';
import { TrustScene } from './scenes/TrustScene';
import { TryItScene } from './scenes/TryItScene';
import { UseCasesScene } from './scenes/UseCasesScene';

type Theme = 'dark' | 'light';

export function App() {
  const { progressByChapter, activeChapter, reducedMotion } = useScrollProgress();
  const [theme, setTheme] = useState<Theme>('dark');

  // Sync initial theme from pre-paint document attribute after hydration (prevents SSR mismatch)
  useEffect(() => {
    const attr = document.documentElement.getAttribute('data-theme');
    if (attr === 'light' || attr === 'dark') {
      setTheme(attr);
    }
  }, []);

  useEffect(() => {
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
        // Ignore storage errors in restricted browsing modes
      }
      return next;
    });
  };

  return (
    <>
      <a href="#main-content" className="skip-link">
        Skip to story
      </a>

      <header className="site-header">
        <div className="header-inner">
          <a href="#cold-open" className="brand-lockup" aria-label="ReconFlow home">
            <span className="brand-name-row">
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
              >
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
            <span className="brand-subline">{SITE.headerTagline}</span>
          </a>

          <nav className="header-nav" aria-label="Primary navigation">
            {SITE.nav.map((item) => (
              <a key={item.href} href={item.href}>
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
              href={LINKS.repoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-sm hide-xs"
            >
              {SITE.ctaGithub}
            </a>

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

      <ChapterRail activeChapter={activeChapter} />

      <main id="main-content" className="page-main">
        <ColdOpenScene progress={progressByChapter['cold-open']} reducedMotion={reducedMotion} />
        <OneWordScene progress={progressByChapter['one-word']} />
        <ListeningScene progress={progressByChapter.listening} />
        <NoiseScene progress={progressByChapter.noise} />
        <TableScene progress={progressByChapter.table} />
        <NotOnOurMachineScene progress={progressByChapter['not-on-our-machine']} />
        <TryItScene reducedMotion={reducedMotion} />
        <ToolbeltScene progress={progressByChapter.toolbelt} />
        <UseCasesScene progress={progressByChapter['use-cases']} />
        <ControlScene />
        <TrustScene />
        <OsintScene progress={progressByChapter.osint} />
        <CloseScene />
      </main>

      <footer className="site-footer">
        <div className="chapter-container">
          <div className="footer-grid">
            <div>
              <div className="brand-name" style={{ marginBottom: '6px' }}>
                {SITE.name}
              </div>
              <p style={{ margin: '0 0 12px 0', fontSize: '0.86rem', color: 'var(--muted)', maxWidth: '30ch' }}>
                {SITE.headerTagline}. Tools execute on your own server.
              </p>
              <p className="mono" style={{ margin: 0, fontSize: '0.75rem', color: 'var(--text)' }}>
                {FOOTER.privacyNote}
              </p>
            </div>

            <div>
              <h2 className="footer-heading">Project</h2>
              <ul className="footer-list">
                <li>
                  <a href={LINKS.appUrl} target="_blank" rel="noopener noreferrer">
                    {SITE.ctaOpen}
                  </a>
                </li>
                <li>
                  <a href={LINKS.repoUrl} target="_blank" rel="noopener noreferrer">
                    GitHub repository
                  </a>
                </li>
                <li>
                  <a href={LINKS.licenseUrl} target="_blank" rel="noopener noreferrer">
                    {FOOTER.license}
                  </a>
                </li>
              </ul>
            </div>

            <div>
              <h2 className="footer-heading">Security & Ethics</h2>
              <ul className="footer-list">
                <li>
                  <a href={LINKS.responsibleUseUrl} target="_blank" rel="noopener noreferrer">
                    Responsible Use
                  </a>
                </li>
                <li>
                  <a href={LINKS.securityUrl} target="_blank" rel="noopener noreferrer">
                    Security Policy
                  </a>
                </li>
                <li className="mono" style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
                  {FOOTER.securityContact}
                </li>
              </ul>
            </div>

            <div>
              <h2 className="footer-heading">Open-Source Tools</h2>
              <ul className="footer-list">
                {TOOLBELT.tools
                  .filter((t) => t.id !== 'javascript')
                  .map((tool) => (
                    <li key={tool.id}>
                      <a href={tool.repoUrl} target="_blank" rel="noopener noreferrer" className="mono">
                        {tool.name}
                      </a>
                    </li>
                  ))}
              </ul>
            </div>
          </div>

          <div className="footer-bottom">
            <span>{FOOTER.toolCreditsNote}</span>
            <span className="mono">All demo targets use RFC 2606 / RFC 6761 reserved domains.</span>
          </div>
        </div>
      </footer>
    </>
  );
}
