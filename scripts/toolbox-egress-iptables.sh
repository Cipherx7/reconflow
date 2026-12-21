#!/usr/bin/env sh
# Egress firewall rules for the ReconFlow Kali toolbox container (Linux Docker hosts).
# Uses DOCKER-USER chain to block toolbox egress to:
#   - Cloud metadata endpoints (169.254.169.254, 169.254.0.0/16)
#   - RFC 1918 private networks (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16)
#   - Loopback & CGNAT (127.0.0.0/8, 100.64.0.0/10)
# While still allowing the toolbox container to reach the ReconFlow relay container on toolbox_net
# and outbound public internet targets.
#
# Run as root on the Docker host after starting `docker-compose.toolbox.yml`:
#   sudo sh scripts/toolbox-egress-iptables.sh
# To remove the rules later:
#   sudo sh scripts/toolbox-egress-iptables.sh --remove

set -eu

BRIDGE_NET="${TOOLBOX_DOCKER_NETWORK:-reconflow-toolbox-net}"
CHAIN="DOCKER-USER"
MODE="${1:-apply}"

if ! command -v iptables >/dev/null 2>&1; then
  echo "ERROR: iptables is required on the Linux Docker host." >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: docker CLI is required to inspect ${BRIDGE_NET}." >&2
  exit 1
fi

SUBNET="$(docker network inspect "${BRIDGE_NET}" --format '{{(index .IPAM.Config 0).Subnet}}' 2>/dev/null || true)"
if [ -z "${SUBNET}" ]; then
  echo "ERROR: Could not determine subnet for Docker network '${BRIDGE_NET}'." >&2
  exit 1
fi

RELAY_IP="$(docker inspect reconflow --format "{{with index .NetworkSettings.Networks \"${BRIDGE_NET}\"}}{{.IPAddress}}{{end}}" 2>/dev/null || true)"

rule_exists() {
  iptables -C "${CHAIN}" "$@" 2>/dev/null
}

add_rule() {
  if ! rule_exists "$@"; then
    iptables -I "${CHAIN}" 1 "$@"
  fi
}

del_rule() {
  while rule_exists "$@"; do
    iptables -D "${CHAIN}" "$@"
  done
}

BLOCKED_CIDRS="169.254.0.0/16 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 127.0.0.0/8 100.64.0.0/10"

if [ "${MODE}" = "--remove" ]; then
  echo "Removing ReconFlow toolbox DOCKER-USER egress rules for ${SUBNET}..."
  for cidr in ${BLOCKED_CIDRS}; do
    del_rule -s "${SUBNET}" -d "${cidr}" -j DROP
  done
  if [ -n "${RELAY_IP}" ]; then
    del_rule -s "${SUBNET}" -d "${RELAY_IP}/32" -p tcp --dport 3000 -j ACCEPT
  fi
  echo "Done."
  exit 0
fi

echo "Applying ReconFlow toolbox DOCKER-USER egress rules for ${SUBNET}..."
# Insert DROP rules first, then insert ACCEPT rules ABOVE them so relay traffic succeeds.
for cidr in ${BLOCKED_CIDRS}; do
  add_rule -s "${SUBNET}" -d "${cidr}" -j DROP
done

if [ -n "${RELAY_IP}" ]; then
  add_rule -s "${SUBNET}" -d "${RELAY_IP}/32" -p tcp --dport 3000 -j ACCEPT
  echo "Allowed toolbox -> ReconFlow relay at ${RELAY_IP}:3000"
else
  echo "WARN: Could not inspect 'reconflow' IP on ${BRIDGE_NET}; verify relay connectivity." >&2
fi

echo "Blocked toolbox egress to RFC1918, loopback, link-local, metadata, and CGNAT."
echo "Note: Apply equivalent ip6tables rules for IPv6 if IPv6 is enabled on Docker."
