# Contributing to ReconFlow

Thank you for contributing to ReconFlow!

## Scope of the Project

ReconFlow is strictly a **reconnaissance workflow builder** for authorized bug bounty hunting and VAPT. Pull requests adding exploitation payloads, credential brute-forcing, DoS tooling, or arbitrary remote shell execution will not be merged.

## Local Development

```bash
npm install
npm run dev
```

To test against a local PostgreSQL instance:

```bash
DATABASE_URL=postgres://reconflow:password@127.0.0.1:5432/reconflow npm run db:migrate
DATABASE_URL=postgres://reconflow:password@127.0.0.1:5432/reconflow npm run dev
```

## Required Checks Before Opening a PR

Run all local verification gates before submitting:

```bash
npm run lint
npm test
node scripts/check-secrets.mjs
npm run build && node scripts/check-no-google.mjs
sh -n scripts/install.sh scripts/check.sh scripts/backup.sh scripts/restore.sh
```

If you modified the Go agent (`apps/agent/`):

```bash
cd apps/agent && go test -race ./... && go vet ./...
```

## Adding a New Recon Tool Node

See [`docs/adding-a-node.md`](docs/adding-a-node.md) for the exact plugin interface, allowlist registration, argument validation rules, and parser tests required for new reconnaissance nodes.
