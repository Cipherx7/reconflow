# syntax=docker/dockerfile:1.7

ARG NODE_IMAGE=node:22.14.0-slim
ARG GO_IMAGE=golang:1.24.2-bookworm
ARG AGENT_VERSION=v0.1.0

FROM ${GO_IMAGE} AS agent-builder
ARG AGENT_VERSION=v0.1.0
WORKDIR /agent-src
COPY apps/agent/go.mod apps/agent/go.sum ./
RUN go mod download
COPY apps/agent/ ./
RUN mkdir -p "/out/agent-${AGENT_VERSION}" \
  && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o "/out/agent-${AGENT_VERSION}/reconflow-agent_linux_amd64" ./cmd/reconflow-agent \
  && CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o "/out/agent-${AGENT_VERSION}/reconflow-agent_linux_arm64" ./cmd/reconflow-agent \
  && cd "/out/agent-${AGENT_VERSION}" \
  && sha256sum reconflow-agent_linux_amd64 reconflow-agent_linux_arm64 > SHA256SUMS

FROM ${NODE_IMAGE} AS deps
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM deps AS prod-deps
RUN npm prune --omit=dev

FROM deps AS builder
COPY . .
RUN npm run build
RUN node scripts/check-no-google.mjs --dist-only

FROM ${NODE_IMAGE} AS runner
WORKDIR /app

ARG UID=1001
ARG GID=1001
ARG VERSION=dev
ARG VCS_REF=unknown
ARG BUILD_DATE=unknown
ARG SOURCE_URL=https://github.com/reconflow/reconflow

LABEL org.opencontainers.image.title="ReconFlow" \
      org.opencontainers.image.description="Visual node-based reconnaissance workflow builder backed by PostgreSQL (BYOS Agent + Relay)" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${VCS_REF}" \
      org.opencontainers.image.created="${BUILD_DATE}" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.source="${SOURCE_URL}"

# Install tini for proper PID 1 signal forwarding (SIGTERM graceful shutdown) and ca-certificates
RUN apt-get update \
  && apt-get install -y --no-install-recommends tini ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    PORT=3000 \
    HOME=/tmp \
    RECONFLOW_SELF_HOSTED=true \
    PUBLIC_MODE=false \
    AUTH_MODE=none \
    ALLOW_BACKEND_SSH=false \
    DATABASE_SSL=prefer \
    RECONFLOW_DATA_DIR=/data \
    RECONFLOW_TRANSPORT=agent \
    RECONFLOW_ALLOW_MOCK=false

# Create non-root runtime user and persistent volume directories (compatible with read-only rootfs)
RUN groupadd -g "${GID}" reconflow \
  && useradd -u "${UID}" -g reconflow -m -d /home/reconflow -s /usr/sbin/nologin reconflow \
  && mkdir -p /data /data/backups /bootstrap /toolbox-data \
  && chown -R reconflow:reconflow /data /bootstrap /toolbox-data /home/reconflow

COPY --from=builder --chown=reconflow:reconflow /app/package.json ./package.json
COPY --from=builder --chown=reconflow:reconflow /app/tsconfig.json ./tsconfig.json
COPY --from=prod-deps --chown=reconflow:reconflow /app/node_modules ./node_modules
COPY --from=builder --chown=reconflow:reconflow /app/dist ./dist
COPY --from=agent-builder --chown=reconflow:reconflow /out ./dist/agent-releases
COPY --from=builder --chown=reconflow:reconflow /app/packages ./packages
COPY --from=builder --chown=reconflow:reconflow /app/templates ./templates
COPY --from=builder --chown=reconflow:reconflow /app/scripts/install.sh ./scripts/install.sh
COPY --from=builder --chown=reconflow:reconflow /app/scripts/check.sh ./scripts/check.sh
COPY --from=builder --chown=reconflow:reconflow /app/server.ts ./server.ts
COPY --from=builder --chown=reconflow:reconflow /app/src ./src

VOLUME ["/data"]

USER reconflow
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["/usr/bin/tini", "-s", "--"]
CMD ["./node_modules/.bin/tsx", "server.ts"]
