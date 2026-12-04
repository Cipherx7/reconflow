# Multi-stage Dockerfile for running reconflow-agent in a Linux container
# (useful for containerized recon workers or macOS users running Docker Desktop)

FROM golang:1.24.2-bookworm AS builder
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
ARG TARGETOS=linux
ARG TARGETARCH=amd64
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} \
    go build -trimpath -ldflags="-s -w" -o /out/reconflow-agent ./cmd/reconflow-agent

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl git unzip libpcap0.8 tini \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --create-home --home-dir /var/lib/reconflow-agent --shell /usr/sbin/nologin reconflow-agent

COPY --from=builder /out/reconflow-agent /usr/local/bin/reconflow-agent
RUN mkdir -p /etc/reconflow-agent /var/lib/reconflow-agent \
    && chown -R reconflow-agent:reconflow-agent /etc/reconflow-agent /var/lib/reconflow-agent

USER reconflow-agent
WORKDIR /var/lib/reconflow-agent
VOLUME ["/etc/reconflow-agent", "/var/lib/reconflow-agent"]

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/reconflow-agent"]
CMD ["run", "--config", "/etc/reconflow-agent/config.json"]
