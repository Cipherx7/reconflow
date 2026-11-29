import { useMemo, useState } from 'react';
import { CheckCircle2, Moon, Sun, ShieldCheck, Lock, LogOut } from 'lucide-react';
import { checkTargetInScope } from '../shared/scope';
import { useReconStore } from '../store/useReconStore';

export function SettingsView() {
  const workflow = useReconStore((s) => s.workflow);
  const theme = useReconStore((s) => s.theme);
  const edgeStyle = useReconStore((s) => s.edgeStyle);
  const transportMode = useReconStore((s) => s.transportMode);
  const rateLimits = useReconStore((s) => s.rateLimits);
  const auditLogs = useReconStore((s) => s.auditLogs);
  const user = useReconStore((s) => s.user);
  const previewMode = useReconStore((s) => s.previewMode);

  const setTheme = useReconStore((s) => s.setTheme);
  const setEdgeStyle = useReconStore((s) => s.setEdgeStyle);
  const updateScope = useReconStore((s) => s.updateScope);
  const acknowledgeAuthorization = useReconStore((s) => s.acknowledgeAuthorization);
  const updateWorkspaceSettings = useReconStore((s) => s.updateWorkspaceSettings);
  const register = useReconStore((s) => s.register);
  const login = useReconStore((s) => s.login);
  const logout = useReconStore((s) => s.logout);
  const setToast = useReconStore((s) => s.setToast);

  const [testTarget, setTestTarget] = useState('api.example.com');
  const [localRates, setLocalRates] = useState(rateLimits);
  const [authEmail, setAuthEmail] = useState('');
  const [authPass, setAuthPass] = useState('');
  const [authTab, setAuthTab] = useState<'register' | 'login'>('register');

  const scopeVerdict = useMemo(() => {
    if (!workflow || !testTarget.trim()) return null;
    return checkTargetInScope(testTarget, workflow.scope);
  }, [workflow, testTarget]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (authTab === 'register') await register(authEmail.trim(), authPass);
      else await login(authEmail.trim(), authPass);
      setAuthEmail('');
      setAuthPass('');
    } catch (err) {
      setToast({ kind: 'err', message: err instanceof Error ? err.message : 'Authentication failed' });
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="border-b border-[var(--rf-line)] pb-4 flex flex-wrap items-baseline justify-between gap-4">
          <div>
            <h1 className="text-[18px] font-semibold text-[var(--rf-fg)]">Scope, ethics &amp; workspace settings</h1>
            <p className="mt-1 text-[13px] text-[var(--rf-mut)]">
              Every target passes strict scope enforcement before any node touches it. All executions are written to an append-only audit log.
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)]">
            <button
              type="button"
              onClick={() => setTheme('dark')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium ${
                theme === 'dark' ? 'bg-[var(--rf-panel2)] text-[var(--rf-fg)]' : 'text-[var(--rf-mut)]'
              }`}
            >
              <Moon className="w-3.5 h-3.5" aria-hidden="true" />
              Dark
            </button>
            <button
              type="button"
              onClick={() => setTheme('light')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium ${
                theme === 'light' ? 'bg-[var(--rf-panel2)] text-[var(--rf-fg)]' : 'text-[var(--rf-mut)]'
              }`}
            >
              <Sun className="w-3.5 h-3.5" aria-hidden="true" />
              Light
            </button>
          </div>
        </div>

        {/* Canvas Appearance: Connector Line Style */}
        <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">Canvas connector lines</h2>
            <p className="text-[12.5px] text-[var(--rf-mut)] mt-0.5">
              Choose between straight right-angle connectors or smooth curved Bezier lines between workflow nodes.
            </p>
          </div>
          <div className="flex items-center gap-2" role="radiogroup" aria-label="Connector line style">
            <button
              type="button"
              role="radio"
              aria-checked={edgeStyle === 'straight'}
              onClick={() => setEdgeStyle('straight')}
              className={`inline-flex items-center gap-2.5 px-3 py-2 rounded-md border text-[12.5px] font-medium transition-colors ${
                edgeStyle === 'straight'
                  ? 'border-[var(--rf-accent)] bg-[var(--rf-panel2)] text-[var(--rf-fg)]'
                  : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
              }`}
            >
              <svg width="26" height="14" viewBox="0 0 26 14" fill="none" aria-hidden="true">
                <path
                  d="M2 11 H13 V3 H24"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span>Straight lines</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={edgeStyle === 'curved'}
              onClick={() => setEdgeStyle('curved')}
              className={`inline-flex items-center gap-2.5 px-3 py-2 rounded-md border text-[12.5px] font-medium transition-colors ${
                edgeStyle === 'curved'
                  ? 'border-[var(--rf-accent)] bg-[var(--rf-panel2)] text-[var(--rf-fg)]'
                  : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
              }`}
            >
              <svg width="26" height="14" viewBox="0 0 26 14" fill="none" aria-hidden="true">
                <path
                  d="M2 11 C11 11, 15 3, 24 3"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
              </svg>
              <span>Curved lines</span>
            </button>
          </div>
        </section>

        {/* Section 1: Mandatory Scope & Live Tester */}
        {workflow && (
          <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">Workflow scope guardrails</h2>
                <p className="text-[12.5px] text-[var(--rf-mut)] mt-0.5">
                  Out-of-scope rules always take precedence over in-scope wildcards. Unmatched hosts are dropped by default.
                </p>
              </div>
              {workflow.scope.authorized ? (
                <div className="inline-flex items-center gap-1.5 font-mono text-[12px] text-[var(--rf-ok)]">
                  <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                  <span>
                    Authorized {workflow.scope.authorizedAt ? new Date(workflow.scope.authorizedAt).toLocaleString() : ''}
                  </span>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => void acknowledgeAuthorization()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium"
                >
                  <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                  Acknowledge authorization
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label className="block text-[12px] font-medium text-[var(--rf-mut)]">
                In-scope domains / wildcards / CIDRs (one per line)
                <textarea
                  rows={4}
                  value={workflow.scope.inScope.join('\n')}
                  onChange={(e) =>
                    updateScope({
                      inScope: e.target.value
                        .split('\n')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    })
                  }
                  placeholder={'*.example.com\nexample.com'}
                  className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-2 font-mono text-[12px] text-[var(--rf-fg)]"
                />
              </label>
              <label className="block text-[12px] font-medium text-[var(--rf-mut)]">
                Out-of-scope exclusions (one per line)
                <textarea
                  rows={4}
                  value={workflow.scope.outOfScope.join('\n')}
                  onChange={(e) =>
                    updateScope({
                      outOfScope: e.target.value
                        .split('\n')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    })
                  }
                  placeholder={'admin.example.com\nbilling.example.com'}
                  className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-2 font-mono text-[12px] text-[var(--rf-fg)]"
                />
              </label>
            </div>

            {/* Live Scope Tester */}
            <div className="pt-3 border-t border-[var(--rf-line)] flex flex-wrap items-center gap-3">
              <label className="text-[12px] text-[var(--rf-mut)] flex items-center gap-2 flex-1 min-w-[240px]">
                <span className="whitespace-nowrap">Test target:</span>
                <input
                  type="text"
                  value={testTarget}
                  onChange={(e) => setTestTarget(e.target.value)}
                  placeholder="https://admin.example.com/login"
                  className="flex-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1 font-mono text-[12px] text-[var(--rf-fg)]"
                />
              </label>
              {scopeVerdict && (
                <div
                  className={`font-mono text-[12px] ${
                    scopeVerdict.allowed ? 'text-[var(--rf-ok)]' : 'text-[var(--rf-bad)]'
                  }`}
                >
                  {scopeVerdict.allowed ? 'ALLOWED' : 'BLOCKED'} — {scopeVerdict.reason}
                </div>
              )}
            </div>
          </section>
        )}

        {/* Section 2: Execution Transport & Rate-Limit Defaults */}
        <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">Execution transport &amp; rate limits</h2>
              <p className="text-[12.5px] text-[var(--rf-mut)] mt-0.5">
                Use MockTransport for zero-network preview and testing, or switch to SshTransport to execute SafeCommands on your own Linux servers over ssh2.
              </p>
            </div>
            <div className="flex items-center gap-1 p-1 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)]">
              <button
                type="button"
                onClick={() => void updateWorkspaceSettings({ transportMode: 'mock' })}
                className={`px-3 py-1 rounded text-[12px] font-mono ${
                  transportMode === 'mock'
                    ? 'bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] font-medium'
                    : 'text-[var(--rf-mut)]'
                }`}
              >
                MockTransport
              </button>
              <button
                type="button"
                onClick={() => void updateWorkspaceSettings({ transportMode: 'ssh' })}
                className={`px-3 py-1 rounded text-[12px] font-mono ${
                  transportMode === 'ssh'
                    ? 'bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] font-medium'
                    : 'text-[var(--rf-mut)]'
                }`}
              >
                SshTransport (BYOS)
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
            {(
              [
                ['subfinderRate', 'subfinder req/s'],
                ['nucleiRate', 'nuclei req/s'],
                ['nucleiConcurrency', 'nuclei concurrency'],
                ['gauThreads', 'gau threads'],
                ['httpxThreads', 'httpx threads'],
                ['perServerConcurrency', 'Per-server jobs'],
                ['defaultTimeoutSec', 'Node timeout (s)'],
                ['maxOutputMb', 'Output cap (MB)'],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="block text-[11.5px] text-[var(--rf-mut)]">
                {label}
                <input
                  type="number"
                  value={localRates[k]}
                  onChange={(e) => setLocalRates({ ...localRates, [k]: Number(e.target.value) })}
                  className="mt-1 block w-full rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)] tabular-nums"
                />
              </label>
            ))}
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void updateWorkspaceSettings({ rateLimits: localRates })}
              className="px-3.5 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium"
            >
              Save rate-limit defaults
            </button>
          </div>
        </section>

        {/* Section 3: Workspace Authentication */}
        <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--rf-fg)] flex items-center gap-2">
                <Lock className="w-4 h-4 text-[var(--rf-mut)]" aria-hidden="true" />
                Workspace authentication
              </h2>
              <p className="text-[12.5px] text-[var(--rf-mut)] mt-0.5">
                {previewMode
                  ? 'Running in local preview workspace. Claim an owner account with email and password before sharing or deploying.'
                  : `Signed in as ${user?.email} (workspace ${user?.workspaceId}). Bearer token is kept strictly in memory.`}
              </p>
            </div>
            {!previewMode && (
              <button
                type="button"
                onClick={() => void logout()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] text-[12.5px] text-[var(--rf-fg)] hover:border-[var(--rf-bad)]"
              >
                <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                Sign out
              </button>
            )}
          </div>

          {previewMode && (
            <form onSubmit={(e) => void handleAuthSubmit(e)} className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2.5 pt-2">
              <input
                type="email"
                required
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                placeholder="researcher@team.com"
                aria-label="Account email"
                className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 text-[12.5px] text-[var(--rf-fg)]"
              />
              <input
                type="password"
                required
                minLength={8}
                value={authPass}
                onChange={(e) => setAuthPass(e.target.value)}
                placeholder="Password (min 8 chars)"
                aria-label="Account password"
                className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 text-[12.5px] text-[var(--rf-fg)]"
              />
              <div className="flex gap-1.5">
                <button
                  type="submit"
                  onClick={() => setAuthTab('register')}
                  className="px-3.5 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium whitespace-nowrap"
                >
                  Claim workspace
                </button>
              </div>
            </form>
          )}
        </section>

        {/* Section 4: Append-Only Audit Log */}
        <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-3">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">Append-only audit log</h2>
            <span className="font-mono text-[11.5px] text-[var(--rf-mut)]">{auditLogs.length} entries</span>
          </div>
          {auditLogs.length === 0 ? (
            <div className="text-[12.5px] text-[var(--rf-mut)] py-4">
              No commands executed yet. Every remote command, onboarding run, and credential rotation is logged here with secrets redacted.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-72 overflow-y-auto border border-[var(--rf-line)] rounded-md">
              <table className="w-full text-left font-mono text-[11.5px] border-collapse">
                <thead className="sticky top-0 bg-[var(--rf-bg)] border-b border-[var(--rf-line)] text-[var(--rf-mut)]">
                  <tr>
                    <th className="py-1.5 px-3">Timestamp</th>
                    <th className="py-1.5 px-3">Actor</th>
                    <th className="py-1.5 px-3">Action</th>
                    <th className="py-1.5 px-3">Server</th>
                    <th className="py-1.5 px-3">Command (redacted)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--rf-line)]">
                  {auditLogs.map((a) => (
                    <tr key={a.id}>
                      <td className="py-1.5 px-3 text-[var(--rf-mut)] whitespace-nowrap">
                        {new Date(a.createdAt).toLocaleTimeString([], { hour12: false })}
                      </td>
                      <td className="py-1.5 px-3 text-[var(--rf-fg)] whitespace-nowrap">{a.userEmail}</td>
                      <td className="py-1.5 px-3 text-[var(--rf-accent)] whitespace-nowrap">{a.action}</td>
                      <td className="py-1.5 px-3 text-[var(--rf-mut)] whitespace-nowrap">{a.serverName ?? '—'}</td>
                      <td className="py-1.5 px-3 text-[var(--rf-fg)] truncate max-w-md" title={a.commandRedacted}>
                        {a.commandRedacted}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
