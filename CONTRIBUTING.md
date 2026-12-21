# Contributing to ReconFlow

Thank you for contributing to ReconFlow!

## Scope of the Project

ReconFlow is strictly a **reconnaissance workflow builder** for authorized bug bounty hunting and VAPT. Pull requests adding exploitation payloads, credential brute-forcing, DoS tooling, or arbitrary remote shell execution will not be merged.

## Licensing, CLA & `ee/` Boundary

- **Core (outside `ee/`)** is licensed under **AGPL-3.0-only**.
- **Enterprise (`ee/`)** is licensed under the **ReconFlow Enterprise License** (`LicenseRef-ReconFlow-Enterprise`). **Contributions to `ee/` are accepted only from the ReconFlow maintainer team**; external pull requests modifying `ee/` will be closed.
- Before submitting a pull request to core, please sign the **Individual or Corporate CLA** in [`CLA.md`](CLA.md) (verified automatically by CI).

## Developer Certificate of Origin (DCO)

Please sign off every commit (`git commit -s`) adding:

```text
Signed-off-by: Your Name <you@example.com>
```

By adding this line, you certify compliance with the Developer Certificate of Origin v1.1 (https://developercertificate.org/) — that you wrote or have the right to submit the contribution under the project's license.

## SPDX Header Requirement

Every new source file must begin with an SPDX header enforced by `npm run check:spdx`:
- Core files: `// SPDX-License-Identifier: AGPL-3.0-only` (or `# SPDX-License-Identifier: AGPL-3.0-only`)
- `ee/` files: `// SPDX-License-Identifier: LicenseRef-ReconFlow-Enterprise`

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

```bash
npm run lint
npm test
npm run check:secrets
npm run check:spdx
npm run recipes:check
npm run build && npm run check:clean
```

If you modified the Go agent (`apps/agent/`):

```bash
cd apps/agent && go test -race ./... && go vet ./...
```
