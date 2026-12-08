/**
 * ReconFlow Server URL Reachability Classifier & Command Builder.
 *
 * Pure, browser- and Node-safe module used by both server.ts and AddServerWizard
 * to:
 *  1. Classify whether a ReconFlow server URL is loopback, private LAN (RFC1918),
 *     CGNAT/VPN (Tailscale), plain public HTTP, or public HTTPS.
 *  2. Educate self-hosted users (0.0.0.0 / 127.0.0.1 / private IP) when a remote
 *     target VPS will not be able to reach their ReconFlow instance over the internet.
 *  3. Validate custom reachable server URL overrides safely (preventing shell injection)
 *     and build exact check/install/manual commands with self-hosted binary download URLs.
 */

export type ServerReachabilityKind =
  | 'loopback'
  | 'private-lan'
  | 'cgnat-vpn'
  | 'public-http'
  | 'public-https';

export interface ServerReachabilityInfo {
  kind: ServerReachabilityKind;
  origin: string;
  hostname: string;
  port: string;
  protocol: 'http:' | 'https:';
  isPrivateOrLocal: boolean;
  isLoopback: boolean;
  headline: string;
  summary: string;
  whoCanReach: string;
  cannotReach: string;
}

export interface AgentCommandOptions {
  serverUrl: string;
  enrollToken: string;
  trustFingerprint: string | null;
  mode: 'recon-only' | 'allow-installs';
  /**
   * Release base URL passed to `--release-base`.
   * When `'self-hosted'` (or empty), commands download directly from
   * `<serverUrl>/downloads/agent` instead of GitHub Releases.
   */
  releaseBaseUrl?: string | null;
  agentVersion?: string;
}

export interface BuiltAgentCommands {
  serverUrl: string;
  releaseBaseUrl: string;
  releaseSource: 'self-hosted' | 'custom-mirror';
  checkCommand: string;
  installCommand: string;
  manualDownloadCommand: string;
  uninstallCommand: string;
}

function parseIpv4Octets(hostname: string): [number, number, number, number] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!m) return null;
  const nums = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}

export function normalizeServerOrigin(rawInput: string): { ok: true; origin: string; url: URL } | { ok: false; error: string } {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter a server URL (for example https://recon.example.com or http://10.10.20.13:5050).' };
  }
  if (/[\s'"`$;|&<>\\]/.test(trimmed)) {
    return { ok: false, error: 'Server URL contains unsafe whitespace or shell characters.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Enter a valid http:// or https:// URL including the protocol.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http:// and https:// URLs are supported.' };
  }
  if (!parsed.hostname) {
    return { ok: false, error: 'Server URL must include a hostname or IP address.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Do not embed credentials in the server URL.' };
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const origin = `${parsed.protocol}//${parsed.host}${cleanPath}`;
  return { ok: true, origin, url: parsed };
}

export function classifyServerReachability(rawOrigin: string): ServerReachabilityInfo {
  const fallbackOrigin = rawOrigin.trim().replace(/\/+$/, '') || 'http://127.0.0.1:8080';
  let parsed: URL;
  try {
    parsed = new URL(fallbackOrigin);
  } catch {
    parsed = new URL('http://127.0.0.1:8080');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const protocol = parsed.protocol === 'https:' ? 'https:' : 'http:';
  const port = parsed.port || (protocol === 'https:' ? '443' : '80');
  const origin = `${protocol}//${parsed.host}`;

  const ipv4 = parseIpv4Octets(hostname);

  const isLoopback =
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '::1' ||
    hostname === '0.0.0.0' ||
    (ipv4 !== null && (ipv4[0] === 127 || ipv4[0] === 0));

  if (isLoopback) {
    return {
      kind: 'loopback',
      origin,
      hostname,
      port,
      protocol,
      isPrivateOrLocal: true,
      isLoopback: true,
      headline: 'Loopback URL — remote servers cannot reach this address',
      summary: `Your ReconFlow URL (${origin}) points to localhost / 127.0.0.1. An external VPS or another machine on your network cannot curl this URL or open the outbound agent WebSocket back to it.`,
      whoCanReach: 'Only an agent running on this exact same machine (or through a reverse SSH tunnel).',
      cannotReach: 'Cloud VPSes (DigitalOcean, AWS, Hetzner) and other LAN hosts will fail with connection refused.',
    };
  }

  const isCgnat = ipv4 !== null && ipv4[0] === 100 && ipv4[1] >= 64 && ipv4[1] <= 127;
  if (isCgnat) {
    return {
      kind: 'cgnat-vpn',
      origin,
      hostname,
      port,
      protocol,
      isPrivateOrLocal: true,
      isLoopback: false,
      headline: 'Private VPN / CGNAT address (Tailscale / WireGuard)',
      summary: `${origin} uses a 100.64.0.0/10 address. Target servers can only download and connect if they are joined to the same VPN / tailnet.`,
      whoCanReach: 'Servers connected to the same Tailscale, Headscale, or WireGuard network.',
      cannotReach: 'Public cloud VPSes that are not joined to your VPN will time out.',
    };
  }

  const isRfc1918OrLocal =
    (ipv4 !== null &&
      (ipv4[0] === 10 ||
        (ipv4[0] === 172 && ipv4[1] >= 16 && ipv4[1] <= 31) ||
        (ipv4[0] === 192 && ipv4[1] === 168) ||
        (ipv4[0] === 169 && ipv4[1] === 254))) ||
    hostname.startsWith('fc') ||
    hostname.startsWith('fd') ||
    hostname.startsWith('fe80:') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.lan') ||
    hostname.endsWith('.home') ||
    hostname.endsWith('.internal') ||
    !hostname.includes('.');

  if (isRfc1918OrLocal) {
    return {
      kind: 'private-lan',
      origin,
      hostname,
      port,
      protocol,
      isPrivateOrLocal: true,
      isLoopback: false,
      headline: 'Private LAN address — unreachable from external cloud servers',
      summary: `Your ReconFlow instance is hosted on a private network address (${origin}). Because the ReconFlow agent connects outbound from your recon server TO ReconFlow, an internet VPS will not be able to reach ${hostname}.`,
      whoCanReach: `Machines on the same local network / VPN that can route to ${hostname}:${port}.`,
      cannotReach: 'External cloud VPSes on the public internet unless you expose ReconFlow via a domain, VPN, or tunnel.',
    };
  }

  if (protocol === 'http:') {
    return {
      kind: 'public-http',
      origin,
      hostname,
      port,
      protocol,
      isPrivateOrLocal: false,
      isLoopback: false,
      headline: 'Direct HTTP address (unencrypted transport)',
      summary: `${origin} is reachable if TCP port ${port} is open in your firewall, but traffic is unencrypted HTTP. For production recon, switch to HTTPS with Caddy or Nginx UI.`,
      whoCanReach: `Any server that can reach TCP ${hostname}:${port}.`,
      cannotReach: 'Servers behind strict corporate proxies that only allow outbound HTTPS (443).',
    };
  }

  return {
    kind: 'public-https',
    origin,
    hostname,
    port,
    protocol,
    isPrivateOrLocal: false,
    isLoopback: false,
    headline: 'Public HTTPS endpoint ready for remote agents',
    summary: `${origin} is reachable over encrypted HTTPS/WSS from any VPS with outbound TCP 443 access.`,
    whoCanReach: 'Any Linux server or WSL2 host with outbound internet access.',
    cannotReach: 'Air-gapped hosts with no outbound network access.',
  };
}

export function isGitHubPlaceholderReleaseUrl(url?: string | null): boolean {
  if (!url) return true;
  const normalized = url.trim().toLowerCase().replace(/\/+$/, '');
  if (!normalized) return true;
  return normalized === 'https://github.com/reconflow/reconflow/releases/download';
}

export function buildAgentInstallCommands(opts: AgentCommandOptions): BuiltAgentCommands {
  const cleanOrigin = opts.serverUrl.trim().replace(/\/+$/, '');
  const trustFlag = opts.trustFingerprint ? ` --trust-key '${opts.trustFingerprint}'` : '';
  const modeFlag = ` --mode ${opts.mode}`;
  const versionFlag = opts.agentVersion ? ` --version '${opts.agentVersion.startsWith('v') ? opts.agentVersion : `v${opts.agentVersion}`}'` : '';

  const customBase = (opts.releaseBaseUrl ?? '').trim().replace(/\/+$/, '');
  const useSelfHosted = !customBase || customBase === 'self-hosted' || isGitHubPlaceholderReleaseUrl(customBase);
  const resolvedReleaseBase = useSelfHosted ? `${cleanOrigin}/downloads/agent` : customBase;
  const releaseFlag = ` --release-base '${resolvedReleaseBase}'`;

  return {
    serverUrl: cleanOrigin,
    releaseBaseUrl: resolvedReleaseBase,
    releaseSource: useSelfHosted ? 'self-hosted' : 'custom-mirror',
    checkCommand: `curl -fsSL '${cleanOrigin}/check.sh' | sh -s -- --server '${cleanOrigin}' --token '${opts.enrollToken}'`,
    installCommand: `curl -fsSL '${cleanOrigin}/install.sh' | sh -s -- --server '${cleanOrigin}' --token '${opts.enrollToken}'${trustFlag}${modeFlag}${releaseFlag}${versionFlag}`,
    manualDownloadCommand: [
      `curl -fsSL '${cleanOrigin}/install.sh' -o reconflow-install.sh`,
      `less reconflow-install.sh`,
      `sh reconflow-install.sh --server '${cleanOrigin}' --token '${opts.enrollToken}'${trustFlag}${modeFlag}${releaseFlag}${versionFlag}`,
    ].join('\n'),
    uninstallCommand: 'sudo reconflow-agent uninstall || reconflow-agent uninstall',
  };
}
