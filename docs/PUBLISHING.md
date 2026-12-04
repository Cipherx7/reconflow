# Publishing ReconFlow as Open Source

Follow this checklist before making your repository public on GitHub.

## 1. Verify Clean Working Tree

Run all automated verification gates:

```bash
node scripts/check-secrets.mjs
npm run build && node scripts/check-no-google.mjs
sh -n scripts/install.sh scripts/check.sh scripts/backup.sh scripts/restore.sh
npm run lint
npm test
```

Ensure none of these files exist in your working tree or staging area:
- `.master.key`
- `.env`, `.env.local`, `.env.production`
- `service-account.json` / `serviceAccountKey.json`
- `data/*.sqlite` or `backups/*.dump`

## 2. Replace Placeholder Contact & Domain Strings

Update placeholders before tagging your first public release:
- `README.md`: replace `https://YOUR-LIVE-SITE`
- `Dockerfile`: replace `org.opencontainers.image.source` URL
- `SECURITY.md`, `ABUSE.md`, `CODE_OF_CONDUCT.md`: replace `security@YOUR-DOMAIN`, `abuse@YOUR-DOMAIN`, `conduct@YOUR-DOMAIN`

## 3. Rotate Any Previously Exposed Keys

If `.master.key`, database credentials, or any API secret was ever committed in an earlier private repository:
1. Rotate `RECONFLOW_MASTER_KEY` on your production server (re-encrypt stored server credentials or re-enroll agents).
2. Rotate your `DATABASE_URL` / `POSTGRES_PASSWORD` and `ADMIN_PASSWORD`.
3. Remove any legacy cloud secrets from GitHub repository Settings -> Secrets and variables -> Actions.

## 4. Optional: Scrubbing Old Private Git History (Run Locally Only)

If you are migrating an existing private git repo that previously committed `.master.key` or real `.env` files, either start from a clean initial commit or scrub history locally using `git-filter-repo` before pushing to a public remote:

```bash
# Example (inspect carefully in a fresh clone before running):
git filter-repo --invert-paths \
  --path .master.key \
  --path .env
```

Never force-push rewritten history to a shared repository without coordinating with all collaborators.

## 5. Publish First Agent Release & Docker Image

```bash
git tag v0.1.0
git push origin v0.1.0
```

This triggers `.github/workflows/release.yml` (multi-arch GHCR Docker image) and agent release builds (`linux/amd64` + `linux/arm64` binaries + `SHA256SUMS`).
