import { useEffect, useState } from 'react';
import { TopBar } from './components/TopBar';
import { WorkspaceDashboard } from './components/WorkspaceDashboard';
import { WorkflowEditor } from './components/WorkflowEditor';
import { ServersView } from './components/ServersView';
import { RunsView } from './components/RunsView';
import { TemplatesView } from './components/TemplatesView';
import { SettingsView } from './components/SettingsView';
import { OnboardingWizard } from './components/OnboardingWizard';
import { CommandPalette } from './components/CommandPalette';
import { AuthAckModal } from './components/AuthAckModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { useGlobalHotkeys } from './hooks/useGlobalHotkeys';
import { useReconStore } from './store/useReconStore';

function WorkspaceSignInGate() {
  const login = useReconStore((s) => s.login);
  const register = useReconStore((s) => s.register);
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === 'login') await login(email.trim(), password);
      else await register(email.trim(), password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full flex items-center justify-center p-6 bg-[var(--rf-bg)]">
      <div className="w-full max-w-sm rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-6 space-y-4">
        <div>
          <h1 className="text-[17px] font-semibold text-[var(--rf-fg)]">ReconFlow</h1>
          <p className="mt-1 text-[12.5px] text-[var(--rf-mut)]">
            {mode === 'login' ? 'Sign in to access your reconnaissance workspace.' : 'Create a separate workspace account.'}
          </p>
        </div>
        {error && (
          <div className="rounded border border-[var(--rf-bad)]/50 bg-[var(--rf-bad)]/10 px-3 py-2 text-[12px] text-[var(--rf-bad)]">
            {error}
          </div>
        )}
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
          <label className="block text-[12px] text-[var(--rf-mut)]">
            Email
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 text-[13px] text-[var(--rf-fg)]"
            />
          </label>
          <label className="block text-[12px] text-[var(--rf-mut)]">
            Password
            <input
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 text-[13px] text-[var(--rf-fg)]"
            />
          </label>
          <button
            type="submit"
            disabled={busy}
            className="w-full py-2 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[13px] font-medium"
          >
            {busy ? 'Authenticating...' : mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
        </form>
        <button
          type="button"
          onClick={() => setMode(mode === 'login' ? 'register' : 'login')}
          className="text-[12px] text-[var(--rf-accent)] hover:underline"
        >
          {mode === 'login' ? 'Need a new workspace? Register' : 'Already have an account? Sign in'}
        </button>
      </div>
    </div>
  );
}

function AppShell() {
  const view = useReconStore((s) => s.view);
  const loading = useReconStore((s) => s.loading);
  const user = useReconStore((s) => s.user);
  const hasRegisteredUsers = useReconStore((s) => s.hasRegisteredUsers);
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
      void applyHashRoute();
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [applyHashRoute]);

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center bg-[var(--rf-bg)] text-[var(--rf-mut)] font-mono text-[13px]">
        Loading ReconFlow workspace...
      </div>
    );
  }

  if (hasRegisteredUsers && !user) {
    return <WorkspaceSignInGate />;
  }

  return (
    <div className="h-full flex flex-col bg-[var(--rf-bg)] text-[var(--rf-fg)] overflow-hidden">
      <TopBar />

      {view === 'workspace' && <WorkspaceDashboard />}
      {view === 'workflow' && <WorkflowEditor />}
      {view === 'servers' && <ServersView />}
      {view === 'runs' && <RunsView />}
      {view === 'templates' && <TemplatesView />}
      {view === 'settings' && <SettingsView />}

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
