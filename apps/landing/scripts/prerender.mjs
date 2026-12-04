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
const appHtml = render();

const template = fs.readFileSync(indexPath, 'utf8');
if (!template.includes('<!--PRERENDER_OUTLET-->')) {
  throw new Error('Missing <!--PRERENDER_OUTLET--> marker in dist/index.html');
}

const finalHtml = template.replace('<!--PRERENDER_OUTLET-->', appHtml);
fs.writeFileSync(indexPath, finalHtml, 'utf8');

// Clean up temporary SSR build output
fs.rmSync(ssrDir, { recursive: true, force: true });

// Verify prerendered story content is readable without JavaScript
const requiredPhrases = [
  'Visual recon workflows for security testing',
  'How much of a company can you see from one word?',
  'ReconFlow is where you wire those listeners together.',
  'Not on our machine. Always on yours.',
  'Simulated demo. No network requests are made.',
  'Scoped to domains and organisations you are authorised to assess.',
  'No trackers. No cookies.',
];

for (const phrase of requiredPhrases) {
  if (!finalHtml.includes(phrase)) {
    throw new Error(`Prerender verification failed — missing phrase: "${phrase}"`);
  }
}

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
const htmlGzipKb = (zlib.gzipSync(Buffer.from(finalHtml, 'utf8'), { level: 9 }).length / 1024).toFixed(1);

console.log(
  `[prerender] OK — HTML: ${htmlGzipKb} KB gz | JS: ${jsGzipKb} KB gz (${(totalJsRaw / 1024).toFixed(1)} KB raw) | CSS: ${cssGzipKb} KB gz | self-hosted fonts: ${fontFileCount} files`,
);

if (totalJsGzip > 200 * 1024) {
  throw new Error(`JS gzipped budget exceeded: ${jsGzipKb} KB > 200 KB`);
}
