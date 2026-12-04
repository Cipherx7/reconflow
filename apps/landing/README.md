# ReconFlow Landing Page (`apps/landing`)

Standalone, static, scroll-driven public home page for ReconFlow. Zero backend, zero database, zero cookies, zero third-party runtime requests.

## Configuration

Copy `.env.example` to `.env` and replace the placeholder URLs before deploying:

- `VITE_APP_URL` — URL of your hosted or self-hosted ReconFlow product app (default: `https://YOUR-LIVE-SITE`)
- `VITE_REPO_URL` — Public GitHub repository URL (default: `https://github.com/YOUR-ORG/reconflow`)
- `VITE_SITE_URL` — Public canonical URL of this landing site (also replace `https://YOUR-LANDING-URL` in `index.html`, `public/robots.txt`, and `public/sitemap.xml`)

Also replace `security@YOUR-DOMAIN (placeholder)` in `src/content.ts` with your real security contact email.

## Local Development & Build

```bash
npm install
npm run dev      # http://localhost:4173
npm test         # unit tests for timeline math, demo data, and copy guards
npm run build    # typecheck + Vite static build + HTML prerender + <200 KB JS gzip check
npm run preview
```

## Deploying Anywhere Static

Build output lives in `dist/` with full prerendered HTML in `dist/index.html`:

- **Netlify / Render Static / Cloudflare Pages / Nginx:** build command `npm run build`, publish directory `dist`.
- **Docker (unprivileged Nginx on port 8080):**

```bash
docker build \
  --build-arg VITE_APP_URL=https://app.example.org \
  --build-arg VITE_REPO_URL=https://github.com/your-org/reconflow \
  -t reconflow-landing .
docker run -p 8080:8080 reconflow-landing
```
