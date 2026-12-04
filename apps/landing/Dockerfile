# Static multi-stage build for ReconFlow Landing Page (non-root unprivileged Nginx)
FROM node:22-alpine AS builder

WORKDIR /app

ARG VITE_APP_URL=https://YOUR-LIVE-SITE
ARG VITE_REPO_URL=https://github.com/YOUR-ORG/reconflow
ARG VITE_SITE_URL=https://YOUR-LANDING-URL

ENV VITE_APP_URL=$VITE_APP_URL \
    VITE_REPO_URL=$VITE_REPO_URL \
    VITE_SITE_URL=$VITE_SITE_URL

COPY package.json ./
RUN npm install --no-audit --no-fund

COPY . .
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.27-alpine

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/ >/dev/null 2>&1 || exit 1
