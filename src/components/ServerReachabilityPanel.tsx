import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Globe,
  Link2,
  RotateCcw,
} from 'lucide-react';
import {
  classifyServerReachability,
  normalizeServerOrigin,
  type ServerReachabilityInfo,
} from '../shared/serverReachability';

interface ServerReachabilityPanelProps {
  detectedOrigin: string;
  activeOrigin: string;
  onChangeOrigin: (nextOrigin: string | null) => void;
  onCopyText: (id: string, text: string) => Promise<void>;
  copiedId: string | null;
  compact?: boolean;
}

export function ServerReachabilityPanel({
  detectedOrigin,
  activeOrigin,
  onChangeOrigin,
  onCopyText,
  copiedId,
  compact = false,
}: ServerReachabilityPanelProps) {
  const reachability: ServerReachabilityInfo = classifyServerReachability(activeOrigin);
  const isOverridden = activeOrigin.replace(/\/+$/, '') !== detectedOrigin.replace(/\/+$/, '');

  const [expanded, setExpanded] = useState<boolean>(false);
  const [draftUrl, setDraftUrl] = useState<string>(activeOrigin);
  const [urlError, setUrlError] = useState<string | null>(null);

  const reverseSshCmd = `ssh -N -R ${reachability.port}:127.0.0.1:${reachability.port} user@your-vps-ip`;
  const cloudflaredCmd = `cloudflared tunnel --url http://127.0.0.1:${reachability.port}`;

  const handleApplyUrl = () => {
    const check = normalizeServerOrigin(draftUrl);
    if (!check.ok) {
      setUrlError(check.error);
      return;
    }
    setUrlError(null);
    onChangeOrigin(check.origin);
  };

  const handleResetUrl = () => {
    setUrlError(null);
    setDraftUrl(detectedOrigin);
    onChangeOrigin(null);
  };

  // Public HTTPS / HTTP: offer a compact, quiet override disclosure so operators behind proxies can still adjust URL
  if (!reachability.isPrivateOrLocal) {
    return (
      <div
        data-testid="server-reachability-panel"
        className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] overflow-hidden"
      >
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-[var(--rf-panel2)]/50 transition-colors"
        >
          <div className="flex items-center gap-2 min-w-0">
            <Globe className="w-3.5 h-3.5 text-[var(--rf-ok)] shrink-0" aria-hidden="true" />
            <span className="text-[12px] font-medium text-[var(--rf-fg)] truncate">
              Agent connects to{' '}
              <code className="font-mono text-[11.5px] text-[var(--rf-accent)]">{reachability.origin}</code>
            </span>
          </div>
          <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--rf-mut)] whitespace-nowrap shrink-0">
            {isOverridden ? 'Custom URL' : 'Change URL'}
            {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          </span>
        </button>

        {expanded && (
          <div className="px-3.5 pb-3.5 pt-2.5 border-t border-[var(--rf-line)] space-y-2.5 text-[12px]">
            <p className="text-[var(--rf-mut)]">{reachability.summary}</p>
            <UrlOverrideRow
              draftUrl={draftUrl}
              setDraftUrl={setDraftUrl}
              urlError={urlError}
              isOverridden={isOverridden}
              onApply={handleApplyUrl}
              onReset={handleResetUrl}
            />
          </div>
        )}
      </div>
    );
  }

  // Private LAN / Loopback / CGNAT: always-visible advisory + URL override, with expandable 3-option networking guide
  return (
    <div
      data-testid="server-reachability-panel"
      data-reachability={reachability.kind}
      className="rounded-md border border-[var(--rf-warn)]/45 bg-[var(--rf-warn)]/[0.06] overflow-hidden"
    >
      <div className="px-3.5 py-3 space-y-2.5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 text-[var(--rf-warn)] shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0 space-y-0.5">
              <div className="text-[12.5px] font-semibold text-[var(--rf-fg)]">
                {reachability.headline}
              </div>
              <p className="text-[11.5px] leading-relaxed text-[var(--rf-mut)]">
                {reachability.summary}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[11.5px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] whitespace-nowrap shrink-0 transition-colors"
          >
            {expanded ? 'Hide options' : 'How to connect a VPS'}
            {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          </button>
        </div>

        {!compact && (
          <div className="pt-2 border-t border-[var(--rf-warn)]/20">
            <UrlOverrideRow
              draftUrl={draftUrl}
              setDraftUrl={setDraftUrl}
              urlError={urlError}
              isOverridden={isOverridden}
              onApply={handleApplyUrl}
              onReset={handleResetUrl}
            />
          </div>
        )}
      </div>

      {expanded && (
        <div className="px-3.5 pb-3.5 pt-3 border-t border-[var(--rf-warn)]/25 bg-[var(--rf-bg)]/90 space-y-3 text-[12px]">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-2.5 border-b border-[var(--rf-line)]">
            <div className="space-y-0.5">
              <div className="text-[11px] font-semibold text-[var(--rf-ok)]">Can reach this URL directly</div>
              <p className="text-[11.5px] text-[var(--rf-mut)] leading-relaxed">{reachability.whoCanReach}</p>
            </div>
            <div className="space-y-0.5">
              <div className="text-[11px] font-semibold text-[var(--rf-bad)]">Cannot reach this URL</div>
              <p className="text-[11.5px] text-[var(--rf-mut)] leading-relaxed">{reachability.cannotReach}</p>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-[12px] font-semibold text-[var(--rf-fg)]">
              3 ways to connect a remote VPS when ReconFlow is self-hosted privately
            </div>
            <ol className="space-y-2 text-[11.5px] text-[var(--rf-mut)]">
              <li>
                <strong className="text-[var(--rf-fg)]">1. Same LAN or Tailscale / WireGuard VPN:</strong>{' '}
                Join both hosts to the same VPN (e.g. Tailscale) and enter the VPN URL above.
              </li>
              <li className="space-y-1">
                <div>
                  <strong className="text-[var(--rf-fg)]">2. Public domain or Cloudflare Tunnel (recommended):</strong>{' '}
                  Run <code className="font-mono text-[var(--rf-fg)]">sh scripts/setup.sh</code> with Caddy / Nginx UI, or expose temporarily with:
                </div>
                <div className="flex items-center justify-between gap-2 rounded border border-[var(--rf-line)] bg-[var(--rf-code)] px-2.5 py-1.5">
                  <code className="font-mono text-[11px] text-[var(--rf-code-fg)] truncate">{cloudflaredCmd}</code>
                  <button
                    type="button"
                    onClick={() => void onCopyText('reach-cf', cloudflaredCmd)}
                    className="inline-flex items-center gap-1 text-[11px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] whitespace-nowrap shrink-0"
                  >
                    {copiedId === 'reach-cf' ? <Check className="w-3 h-3 text-[var(--rf-ok)]" /> : <Copy className="w-3 h-3" />}
                    {copiedId === 'reach-cf' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </li>
              <li className="space-y-1">
                <div>
                  <strong className="text-[var(--rf-fg)]">3. Reverse SSH tunnel (no public IP needed):</strong>{' '}
                  Run on your ReconFlow host, then use <code className="font-mono text-[var(--rf-fg)]">http://127.0.0.1:{reachability.port}</code> on that VPS:
                </div>
                <div className="flex items-center justify-between gap-2 rounded border border-[var(--rf-line)] bg-[var(--rf-code)] px-2.5 py-1.5">
                  <code className="font-mono text-[11px] text-[var(--rf-code-fg)] truncate">{reverseSshCmd}</code>
                  <button
                    type="button"
                    onClick={() => void onCopyText('reach-ssh', reverseSshCmd)}
                    className="inline-flex items-center gap-1 text-[11px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] whitespace-nowrap shrink-0"
                  >
                    {copiedId === 'reach-ssh' ? <Check className="w-3 h-3 text-[var(--rf-ok)]" /> : <Copy className="w-3 h-3" />}
                    {copiedId === 'reach-ssh' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </li>
            </ol>
          </div>
        </div>
      )}
    </div>
  );
}

function UrlOverrideRow({
  draftUrl,
  setDraftUrl,
  urlError,
  isOverridden,
  onApply,
  onReset,
}: {
  draftUrl: string;
  setDraftUrl: (v: string) => void;
  urlError: string | null;
  isOverridden: boolean;
  onApply: () => void;
  onReset: () => void;
}) {
  return (
    <div className="space-y-1.5">
      <label className="block text-[11.5px] font-medium text-[var(--rf-fg)]" htmlFor="rf-reachable-url-input">
        <span className="inline-flex items-center gap-1.5">
          <Link2 className="w-3.5 h-3.5 text-[var(--rf-accent)]" aria-hidden="true" />
          Reachable ReconFlow URL (used in check &amp; install commands)
        </span>
      </label>
      <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
        <input
          id="rf-reachable-url-input"
          data-testid="reachable-server-url-input"
          type="url"
          value={draftUrl}
          onChange={(e) => setDraftUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onApply();
            }
          }}
          placeholder="https://recon.yourdomain.com or http://100.64.x.x:5050"
          className="flex-1 min-w-0 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
        />
        <button
          type="button"
          data-testid="apply-reachable-url-btn"
          onClick={onApply}
          className="px-3 py-1.5 rounded-md border border-[var(--rf-accent)] bg-[var(--rf-accent)]/12 text-[12px] font-medium text-[var(--rf-fg)] hover:bg-[var(--rf-accent)]/20 whitespace-nowrap shrink-0 transition-colors"
        >
          Update commands
        </button>
        {isOverridden && (
          <button
            type="button"
            onClick={onReset}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[var(--rf-line)] text-[11.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] whitespace-nowrap shrink-0 transition-colors"
          >
            <RotateCcw className="w-3 h-3" aria-hidden="true" />
            Reset
          </button>
        )}
      </div>
      {urlError && (
        <div className="text-[11.5px] text-[var(--rf-bad)]" role="alert">
          {urlError}
        </div>
      )}
    </div>
  );
}
