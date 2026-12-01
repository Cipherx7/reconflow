# syntax=docker/dockerfile:1

FROM node:22-slim AS builder
WORKDIR /app

# Native build toolchain for better-sqlite3 and ssh2 optional native helpers
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

# Install dependencies (supports both package-lock.json and lockfile-less builds)
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then \
      npm ci --no-audit --no-fund; \
    else \
      npm install --no-audit --no-fund; \
    fi

# Copy application source and compile the Vite frontend bundle
COPY . .
RUN npm run build

FROM node:22-slim AS runner
WORKDIR /app

ARG UID=1001
ARG GID=1001

# Self-hosted container defaults: persist all workflows, versions, runs, audit logs,
# and auto-generated master key on the mounted /data volume.
ENV NODE_ENV=production \
    PORT=3000 \
    HOME=/tmp \
    RECONFLOW_SELF_HOSTED=true \
    RECONFLOW_DATA_DIR=/data \
    RECONFLOW_DB_PATH=/data/reconflow.sqlite \
    RECONFLOW_TRANSPORT=ssh \
    RECONFLOW_ALLOW_MOCK=false

# Create non-root runtime user and persistent /data volume directory
RUN groupadd -g "${GID}" reconflow \
  && useradd -u "${UID}" -g reconflow -m -d /home/reconflow -s /usr/sbin/nologin reconflow \
  && mkdir -p /data /data/backups \
  && chown -R reconflow:reconflow /data /home/reconflow

COPY --from=builder --chown=reconflow:reconflow /app/package.json ./package.json
COPY --from=builder --chown=reconflow:reconflow /app/tsconfig.json ./tsconfig.json
COPY --from=builder --chown=reconflow:reconflow /app/node_modules ./node_modules
COPY --from=builder --chown=reconflow:reconflow /app/dist ./dist
COPY --from=builder --chown=reconflow:reconflow /app/server.ts ./server.ts
COPY --from=builder --chown=reconflow:reconflow /app/src ./src

VOLUME ["/data"]

USER reconflow
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["./node_modules/.bin/tsx", "server.ts"]
