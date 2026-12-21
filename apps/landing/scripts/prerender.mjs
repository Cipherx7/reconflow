// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const ssrDir = path.join(rootDir, 'dist-ssr');
const indexPath = path.join(distDir, 'index.html');
const ssrEntryPath = path.join(ssrDir, 'entry-server.js');

const { render } = await import(pathToFileURL(ssrEntryPath).href);

const template = fs.readFileSync(indexPath, 'utf8');
if (!template.includes('<!--PRERENDER_OUTLET-->')) {
  throw new Error('Missing <!--PRERENDER_OUTLET--> marker in dist/index.html');
}

const ROUTES = [
  {
    pathname: '/',
    outFile: 'index.html',
    title: 'ReconFlow — Visual recon workflows for security testing',
    description:
      'Visual, node-based recon workflows with 48 node manifests and 10 built-in templates. Tools run on your own server via Agent, SSH, or Kali toolbox. AGPL-3.0-only core.',
    canonical: 'https://YOUR-LANDING-URL/',
    requiredPhrases: [
      'Visual recon workflows for security testing',
      'How much of a company can you see from one word?',
      'Wire triggers, sources, and checks left to right.',
      'Not on our machine. Always on yours.',
      'Simulated demo. No network requests are made.',
      '48 nodes across 14 categories.',
      '10 ready-to-run methodology templates.',
      'AGPL-3.0-only',
      'No trackers. No cookies.',
    ],
  },
  {
    pathname: '/pricing',
    outFile: path.join('pricing', 'index.html'),
    title: 'Pricing — ReconFlow',
    description:
      'Compare ReconFlow Community (AGPL-3.0-only) with Pro, Team, and Enterprise editions. Unannounced prices show honestly as Coming soon.',
    canonical: 'https://YOUR-LANDING-URL/pricing',
    requiredPhrases: [
      'Community stays free. Pay only when your team needs it.',
      'Edition comparison',
      'Frequently asked questions',
      'Enterprise &amp; licensing inquiry',
    ],
  },
  {
    pathname: '/credits',
    outFile: path.join('credits', 'index.html'),
    title: 'Open-Source Credits — ReconFlow',
    description:
      'Third-party libraries and CLI reconnaissance tool licenses used with ReconFlow.',
    canonical: 'https://YOUR-LANDING-URL/credits',
    requiredPhrases: [
      'Open-source credits',
      'AGPL-3.0-only',
    ],
  },
  {
    pathname: '/404',
    outFile: '404.html',
    title: 'Page not found — ReconFlow',
    description: 'The requested page was not found.',
    canonical: 'https://YOUR-LANDING-URL/404',
    requiredPhrases: [
      'Page not found',
      'Back to home',
    ],
  },
];

function applyMeta(html, route) {
  return html
    .replace(/<title>[^<]*<\/title>/, `<title>${route.title}</title>`)
    .replace(
      /<meta\s+name="description"\s+content="[^"]*"\s*\/>/,
      `<meta name="description" content="${route.description}" />`,
    )
    .replace(
      /<link\s+rel="canonical"\s+href="[^"]*"\s*\/>/,
      `<link rel="canonical" href="${route.canonical}" />`,
    )
    .replace(
      /<meta\s+property="og:url"\s+content="[^"]*"\s*\/>/,
      `<meta property="og:url" content="${route.canonical}" />`,
    )
    .replace(
      /<meta\s+property="og:title"\s+content="[^"]*"\s*\/>/,
      `<meta property="og:title" content="${route.title}" />`,
    )
    .replace(
      /<meta\s+property="og:description"\s+content="[^"]*"\s*\/>/,
      `<meta property="og:description" content="${route.description}" />`,
    );
}

let homeHtml = '';

for (const route of ROUTES) {
  const appHtml = render(route.pathname);
  const fullHtml = applyMeta(template, route).replace('<!--PRERENDER_OUTLET-->', appHtml);
  const targetPath = path.join(distDir, route.outFile);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, fullHtml, 'utf8');

  if (route.pathname === '/') {
    homeHtml = fullHtml;
  }

  for (const phrase of route.requiredPhrases) {
    if (!fullHtml.includes(phrase)) {
      throw new Error(`Prerender verification failed on ${route.pathname} — missing phrase: "${phrase}"`);
    }
  }

  if (/licenses\/LICENSE-2\.0/i.test(fullHtml)) {
    throw new Error(`Prerender verification failed on ${route.pathname} — found stale Apache-2.0 LICENSE-2.0 URL`);
  }
  if (route.pathname !== '/credits' && /Apache-2\.0/i.test(fullHtml)) {
    throw new Error(`Prerender verification failed on ${route.pathname} — found stale "Apache-2.0" reference`);
  }
}

// Clean up temporary SSR build output
fs.rmSync(ssrDir, { recursive: true, force: true });

// Measure gzipped JS and CSS bundle sizes
const assetsDir = path.join(distDir, 'assets');
let totalJsRaw = 0;
let totalJsGzip = 0;
let totalCssGzip = 0;
let fontFileCount = 0;

if (fs.existsSync(assetsDir)) {
  for (const file of fs.readdirSync(assetsDir)) {
    const full = path.join(assetsDir, file);
    const buf = fs.readFileSync(full);
    if (file.endsWith('.js')) {
      totalJsRaw += buf.length;
      totalJsGzip += zlib.gzipSync(buf, { level: 9 }).length;
    } else if (file.endsWith('.css')) {
      totalCssGzip += zlib.gzipSync(buf, { level: 9 }).length;
    } else if (file.endsWith('.woff2') || file.endsWith('.woff')) {
      fontFileCount += 1;
    }
  }
}

const jsGzipKb = (totalJsGzip / 1024).toFixed(1);
const cssGzipKb = (totalCssGzip / 1024).toFixed(1);
const htmlGzipKb = (zlib.gzipSync(Buffer.from(homeHtml, 'utf8'), { level: 9 }).length / 1024).toFixed(1);

console.log(
  `[prerender] OK (${ROUTES.length} routes) — home HTML: ${htmlGzipKb} KB gz | JS: ${jsGzipKb} KB gz (${(totalJsRaw / 1024).toFixed(1)} KB raw) | CSS: ${cssGzipKb} KB gz | self-hosted fonts: ${fontFileCount} files`,
);

if (totalJsGzip > 200 * 1024) {
  throw new Error(`JS gzipped budget exceeded: ${jsGzipKb} KB > 200 KB`);
}
