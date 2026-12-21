import { useEffect, useState } from 'react';
import { Check, Copy, KeyRound, Link2, X } from 'lucide-react';
import { TopBar } from './components/TopBar';
import { WorkspaceDashboard } from './components/WorkspaceDashboard';
import { WorkflowEditor } from './components/WorkflowEditor';
import { ServersView } from './components/ServersView';
import { RunsView } from './components/RunsView';
import { TemplatesView } from './components/TemplatesView';
import { SettingsView } from './components/SettingsView';
import { PricingView } from './components/PricingView';
import { VendorAdminView } from './components/VendorAdminView';
import { OnboardingWizard } from './components/OnboardingWizard';
import { CommandPalette } from './components/CommandPalette';
import { AuthAckModal } from './components/AuthAckModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { useGlobalHotkeys } from './hooks/useGlobalHotkeys';
import { useReconStore } from './store/useReconStore';

function RecoveryKeyBanner() {
  const recoveryKey = useReconStore((s) => s.recoveryKey);
  const dismissed = useReconStore((s) => s.recoveryBannerDismissed);
  const dismissRecoveryBanner = useReconStore((s) => s.dismissRecoveryBanner);
  const getRecoveryLink = useReconStore((s) => s.getRecoveryLink);

  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  if (dismissed || !recoveryKey) return null;

  const recoveryLink = getRecoveryLink() ?? '';

  const copyText = async (text: string, which: 'key' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Fallback for non-HTTPS contexts
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    if (which === 'key') {
      setCopiedKey(true);
      setTimeout(() => setCopiedKey(false), 2000);
    } else {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    }
  };

  return (
    <div
      role="region"
      aria-label="Workspace recovery key"
      data-testid="recovery-key-banner"
      className="shrink-0 border-b border-[var(--rf-warn)]/40 bg-[var(--rf-warn)]/10 px-4 py-2 flex flex-wrap items-center justify-between gap-3 text-[12px]"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <KeyRound className="w-4 h-4 text-[var(--rf-warn)] shrink-0" aria-hidden="true" />
        <div className="min-w-0">
          <span className="font-medium text-[var(--rf-fg)]">
            Anyone with this key can open your workspace. Save it.
          </span>{' '}
          <span className="text-[var(--rf-mut)]">
            No account needed — losing this key means losing access and encrypted server secrets.
          </span>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0 flex-wrap">
        <code
          data-testid="recovery-key-value"
          className="px-2 py-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[11px] text-[var(--rf-fg)] select-all max-w-[230px] truncate"
          title={recoveryKey}
        >
          {recoveryKey}
        </code>
        <button
          type="button"
          onClick={() => void copyText(recoveryKey, 'key')}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] text-[11.5px] font-medium transition-colors"
        >
          {copiedKey ? <Check className="w-3 h-3 text-[var(--rf-ok)]" /> : <Copy className="w-3 h-3" />}
          {copiedKey ? 'Copied key' : 'Copy key'}
        </button>
        <button
          type="button"
          onClick={() => void copyText(recoveryLink, 'link')}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] text-[11.5px] font-medium transition-colors"
        >
          {copiedLink ? <Check className="w-3 h-3 text-[var(--rf-ok)]" /> : <Link2 className="w-3 h-3" />}
          {copiedLink ? 'Copied link' : 'Copy recovery link'}
        </button>
        <button
          type="button"
          onClick={dismissRecoveryBanner}
          aria-label="Dismiss recovery key banner"
          data-testid="dismiss-recovery-banner"
          className="p-1 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}

function AdminPasswordGateScreen() {
  const unlockAdminPassword = useReconStore((s) => s.unlockAdminPassword);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await unlockAdminPassword(password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Incorrect password');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="h-full flex items-center justify-center bg-[var(--rf-bg)] text-[var(--rf-fg)] p-4">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-sm rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-6 space-y-4 shadow-xl"
        data-testid="admin-password-gate"
      >
        <div className="space-y-1">
          <h1 className="text-[16px] font-semibold">ReconFlow Instance Locked</h1>
          <p className="text-[12px] text-[var(--rf-mut)]">
            Enter the administrator password configured via <code className="font-mono">ADMIN_PASSWORD</code>.
          </p>
        </div>
        {error && (
          <div className="rounded border border-[var(--rf-bad)]/50 bg-[var(--rf-bad)]/10 px-3 py-2 text-[12px] text-[var(--rf-bad)]">
            {error}
          </div>
        )}
        <label className="block text-[12px] text-[var(--rf-mut)]">
          Password
          <input
            type="password"
            required
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2 font-mono text-[13px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
          />
        </label>
        <button
          type="submit"
          disabled={submitting}
          className="w-full py-2 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[13px] font-medium hover:brightness-105 disabled:opacity-50"
        >
          {submitting ? 'Verifying...' : 'Unlock ReconFlow'}
        </button>
      </form>
    </div>
  );
}

function UnauthenticatedExposureBanner() {
  const showWarning = useReconStore((s) => s.runtimeConfig?.features.unauthenticatedExposureWarning);
  if (!showWarning) return null;
  return (
    <div
      role="alert"
      data-testid="unauth-exposure-banner"
      className="shrink-0 border-b border-[var(--rf-bad)]/50 bg-[var(--rf-bad)]/15 px-4 py-2 text-[12px] text-[var(--rf-fg)] flex items-center justify-between gap-3"
    >
      <span>
        <strong className="text-[var(--rf-bad)]">Security warning:</strong> This self-hosted instance is running with{' '}
        <code className="font-mono">AUTH_MODE=none</code> on a non-loopback address. Set{' '}
        <code className="font-mono">AUTH_MODE=password</code> and <code className="font-mono">ADMIN_PASSWORD</code>, or bind to{' '}
        <code className="font-mono">127.0.0.1</code> behind an authenticated reverse proxy.
      </span>
    </div>
  );
}

function InsecureHttpContextBanner() {
  const isInsecureHttp =
    typeof window !== 'undefined' &&
    window.location.protocol === 'http:' &&
    !window.isSecureContext;
  if (!isInsecureHttp) return null;
  return (
    <div
      role="status"
      data-testid="insecure-http-banner"
      className="shrink-0 border-b border-[var(--rf-warn)]/40 bg-[var(--rf-warn)]/10 px-4 py-2 text-[12px] text-[var(--rf-fg)] flex items-center justify-between gap-3"
    >
      <span>
        <strong className="text-[var(--rf-warn)]">Plain HTTP mode:</strong> Browsers disable{' '}
        <code className="font-mono">crypto.subtle</code> on non-HTTPS IP addresses, so browser-side ECDSA agent job signing &amp; vault encryption require HTTPS (run{' '}
        <code className="font-mono">sh scripts/setup.sh</code> with Caddy or Nginx UI) or an SSH tunnel to{' '}
        <code className="font-mono">http://127.0.0.1</code>.
      </span>
    </div>
  );
}

function AppShell() {
  const view = useReconStore((s) => s.view);
  const loading = useReconStore((s) => s.loading);
  const adminAuthRequired = useReconStore((s) => s.adminAuthRequired);
  const adminUnlocked = useReconStore((s) => s.adminUnlocked);
  const toast = useReconStore((s) => s.toast);
  const setToast = useReconStore((s) => s.setToast);
  const bootstrap = useReconStore((s) => s.bootstrap);
  const applyHashRoute = useReconStore((s) => s.applyHashRoute);

  useGlobalHotkeys();

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    const onHashChange = () => {
      if (window.location.hash.startsWith('#recovery/')) {
        void bootstrap();
      } else {
        void applyHashRoute();
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [applyHashRoute, bootstrap]);

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center bg-[var(--rf-bg)] text-[var(--rf-mut)] font-mono text-[13px]">
        Loading ReconFlow workspace...
      </div>
    );
  }

  if (adminAuthRequired && !adminUnlocked) {
    return <AdminPasswordGateScreen />;
  }

  return (
    <div className="h-full flex flex-col bg-[var(--rf-bg)] text-[var(--rf-fg)] overflow-hidden">
      <TopBar />
      <UnauthenticatedExposureBanner />
      <InsecureHttpContextBanner />
      <RecoveryKeyBanner />

      {view === 'workspace' && <WorkspaceDashboard />}
      {view === 'workflow' && <WorkflowEditor />}
      {view === 'servers' && <ServersView />}
      {view === 'runs' && <RunsView />}
      {view === 'templates' && <TemplatesView />}
      {view === 'settings' && <SettingsView />}
      {view === 'pricing' && <PricingView />}
      {view === 'admin' && <VendorAdminView />}

      <OnboardingWizard />
      <CommandPalette />
      <AuthAckModal />

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-4 right-4 z-50 max-w-md rounded-md border px-3.5 py-2 text-[12.5px] bg-[var(--rf-panel)] shadow-lg flex items-center gap-3 ${
            toast.kind === 'err'
              ? 'border-[var(--rf-bad)] text-[var(--rf-bad)]'
              : toast.kind === 'ok'
                ? 'border-[var(--rf-ok)] text-[var(--rf-ok)]'
                : 'border-[var(--rf-accent)] text-[var(--rf-fg)]'
          }`}
        >
          <span>{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss notification"
            className="text-[var(--rf-mut)] hover:text-[var(--rf-fg)] font-mono text-[11px]"
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppShell />
    </ErrorBoundary>
  );
}
