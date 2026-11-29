import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Cloud,
  CloudOff,
  GitBranch,
  History,
  LogIn,
  LogOut,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  deleteWorkflowVersionFromCloud,
  getCloudAuthUser,
  isCloudUserVerified,
  onCloudAuthChanged,
  saveWorkflowVersionToCloud,
  signInWithGoogleCloud,
  signOutCloud,
  subscribeWorkflowVersions,
  type CloudWorkflowVersionRecord,
} from '../firebase';
import { useReconStore } from '../store/useReconStore';

function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

export function CloudVersionHistoryModal() {
  const open = useReconStore((s) => s.cloudHistoryOpen);
  const setOpen = useReconStore((s) => s.setCloudHistoryOpen);
  const workflow = useReconStore((s) => s.workflow);
  const hasUnsavedChanges = useReconStore((s) => s.hasUnsavedChanges);
  const restoreWorkflowFromCloudVersion = useReconStore((s) => s.restoreWorkflowFromCloudVersion);
  const setToast = useReconStore((s) => s.setToast);

  const [cloudUser, setCloudUser] = useState<User | null>(() => getCloudAuthUser());
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [snapshotLabel, setSnapshotLabel] = useState('');
  const [versions, setVersions] = useState<CloudWorkflowVersionRecord[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    const unsub = onCloudAuthChanged((u) => {
      setCloudUser(u);
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    if (!open || !workflow) return;
    if (!isCloudUserVerified(cloudUser)) {
      setVersions([]);
      setLoadingVersions(false);
      return;
    }

    setLoadingVersions(true);
    setErrorMsg(null);
    const unsub = subscribeWorkflowVersions(
      workflow.id,
      (items) => {
        setVersions(items);
        setLoadingVersions(false);
      },
      (err) => {
        setErrorMsg(err.message);
        setLoadingVersions(false);
      },
    );
    return () => unsub();
  }, [open, workflow?.id, cloudUser]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, setOpen]);

  if (!open || !workflow) return null;

  const verified = isCloudUserVerified(cloudUser);

  const handleSignIn = async () => {
    setAuthBusy(true);
    setErrorMsg(null);
    try {
      await signInWithGoogleCloud();
      setToast({ kind: 'ok', message: 'Connected to Firebase Cloud Version History' });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Google sign-in cancelled or failed.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    setAuthBusy(true);
    try {
      await signOutCloud();
      setVersions([]);
      setToast({ kind: 'info', message: 'Disconnected from Firebase Cloud History' });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Sign-out failed.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSaveSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workflow || !verified) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const saved = await saveWorkflowVersionToCloud(workflow, {
        label: snapshotLabel.trim() || undefined,
        trigger: 'manual',
      });
      setSnapshotLabel('');
      setToast({ kind: 'ok', message: `Saved cloud snapshot v${saved.versionNumber} to Firebase` });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save cloud version.');
    } finally {
      setSaving(false);
    }
  };

  const handleRestore = async (version: CloudWorkflowVersionRecord) => {
    setRestoringId(version.versionId);
    setErrorMsg(null);
    try {
      await restoreWorkflowFromCloudVersion(version);
      setOpen(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to restore cloud version.');
    } finally {
      setRestoringId(null);
    }
  };

  const handleDelete = async (version: CloudWorkflowVersionRecord) => {
    setDeletingId(version.versionId);
    setErrorMsg(null);
    try {
      await deleteWorkflowVersionFromCloud(workflow.id, version.versionId);
      setToast({ kind: 'info', message: `Deleted cloud snapshot v${version.versionNumber}` });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete cloud version.');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-end bg-black/55 backdrop-blur-[1px]"
      onClick={() => setOpen(false)}
      role="dialog"
      aria-modal="true"
      aria-label="Cloud version history"
      data-testid="cloud-history-modal"
    >
      <div
        className="w-full max-w-lg h-full bg-[var(--rf-panel)] border-l border-[var(--rf-line)] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--rf-line)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-1.5 rounded-md border border-[var(--rf-accent)]/40 bg-[var(--rf-bg)] text-[var(--rf-accent)]">
              <Cloud className="w-4 h-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[14px] font-semibold text-[var(--rf-fg)] truncate">
                Cloud Version History
              </h2>
              <p className="text-[11.5px] font-mono text-[var(--rf-mut)] truncate">
                {workflow.name} · Firebase Firestore
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Close cloud version history"
            className="p-1.5 rounded-md text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Cloud Storage Architecture Notice */}
        <div className="px-4 py-2.5 border-b border-[var(--rf-line)] bg-[var(--rf-bg)]/60 flex items-center justify-between gap-2 text-[11.5px]">
          <div className="flex items-center gap-2 text-[var(--rf-mut)] min-w-0">
            <ShieldCheck className="w-3.5 h-3.5 text-[var(--rf-ok)] shrink-0" aria-hidden="true" />
            <span className="truncate">
              Stored in Firebase Cloud — never written to BYOS SSH servers.
            </span>
          </div>
          {verified && cloudUser && (
            <button
              type="button"
              onClick={() => void handleSignOut()}
              disabled={authBusy}
              title={`Signed in as ${cloudUser.email ?? 'Google user'}`}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--rf-line)] text-[11px] font-mono text-[var(--rf-mut)] hover:text-[var(--rf-fg)] shrink-0"
            >
              <LogOut className="w-3 h-3" aria-hidden="true" />
              Sign out
            </button>
          )}
        </div>

        {/* Error Banner */}
        {errorMsg && (
          <div className="mx-4 mt-3 rounded-md border border-[var(--rf-bad)]/50 bg-[var(--rf-bad)]/10 px-3 py-2 text-[12px] text-[var(--rf-bad)] break-words">
            {errorMsg}
          </div>
        )}

        {/* Auth Gate or Connected History */}
        {!authReady ? (
          <div className="flex-1 flex items-center justify-center text-[12.5px] font-mono text-[var(--rf-mut)]">
            Checking Firebase cloud session...
          </div>
        ) : !verified ? (
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-4">
            <div className="p-3 rounded-lg border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)]">
              <CloudOff className="w-6 h-6" aria-hidden="true" />
            </div>
            <div className="space-y-1.5 max-w-sm">
              <h3 className="text-[14px] font-semibold text-[var(--rf-fg)]">
                Connect Firebase Cloud History
              </h3>
              <p className="text-[12.5px] text-[var(--rf-mut)] leading-relaxed">
                Sign in with Google to save immutable workflow snapshots in Firebase Cloud Firestore. Only workflow
                graphs, scope lists, and rate limits are synced — SSH credentials and keys never leave your server
                vault.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleSignIn()}
              disabled={authBusy}
              data-testid="cloud-google-signin-btn"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[13px] font-medium hover:brightness-105 transition-all disabled:opacity-50"
            >
              <LogIn className="w-4 h-4" aria-hidden="true" />
              {authBusy ? 'Connecting...' : 'Sign in with Google'}
            </button>
          </div>
        ) : (
          <>
            {/* Connected Account & Save Snapshot Form */}
            <form
              onSubmit={(e) => void handleSaveSnapshot(e)}
              className="p-4 border-b border-[var(--rf-line)] space-y-2.5 bg-[var(--rf-panel)]"
            >
              <div className="flex items-center justify-between text-[11.5px] font-mono">
                <span className="text-[var(--rf-ok)] flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--rf-ok)]" />
                  Synced as {cloudUser?.email}
                </span>
                <span className="text-[var(--rf-mut)] tabular-nums">
                  Current: {workflow.nodes.length} nodes · {workflow.edges.length} edges
                </span>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={snapshotLabel}
                  onChange={(e) => setSnapshotLabel(e.target.value)}
                  maxLength={140}
                  placeholder="Version note (e.g. Added nuclei passive stage)"
                  aria-label="Cloud snapshot label"
                  className="flex-1 min-w-0 px-2.5 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12.5px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={saving}
                  data-testid="save-cloud-version-btn"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium whitespace-nowrap shrink-0 hover:brightness-105 disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" aria-hidden="true" />
                  {saving ? 'Saving...' : 'Save snapshot'}
                </button>
              </div>
              {hasUnsavedChanges && (
                <p className="text-[11px] text-[var(--rf-warn)] font-mono">
                  Editor has unsaved local edits — saving a cloud snapshot captures your current canvas state.
                </p>
              )}
            </form>

            {/* Versions List */}
            <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
              {loadingVersions ? (
                <div className="py-12 text-center font-mono text-[12px] text-[var(--rf-mut)]">
                  Loading cloud versions...
                </div>
              ) : versions.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[var(--rf-line)] bg-[var(--rf-bg)]/40 p-8 text-center space-y-2">
                  <History className="w-5 h-5 text-[var(--rf-mut)] mx-auto" aria-hidden="true" />
                  <p className="text-[13px] font-medium text-[var(--rf-fg)]">No cloud versions saved yet</p>
                  <p className="text-[12px] text-[var(--rf-mut)]">
                    Click &quot;Save snapshot&quot; above or press Ctrl+S while signed in to store a version in
                    Firebase Cloud.
                  </p>
                </div>
              ) : (
                versions.map((ver, index) => {
                  const nodeDelta = ver.nodeCount - workflow.nodes.length;
                  const edgeDelta = ver.edgeCount - workflow.edges.length;
                  const isExpanded = expandedId === ver.versionId;
                  const isRestoring = restoringId === ver.versionId;
                  const isDeleting = deletingId === ver.versionId;

                  return (
                    <div
                      key={ver.versionId}
                      className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-bg)] overflow-hidden"
                    >
                      <div className="p-3 space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--rf-panel2)] border border-[var(--rf-line)] font-mono text-[11px] font-semibold text-[var(--rf-accent)]">
                                <GitBranch className="w-3 h-3" aria-hidden="true" />
                                v{ver.versionNumber}
                              </span>
                              {index === 0 && (
                                <span className="px-1.5 py-0.5 rounded border border-[var(--rf-ok)]/40 text-[var(--rf-ok)] font-mono text-[10px] uppercase">
                                  Latest
                                </span>
                              )}
                              <span className="font-mono text-[10.5px] text-[var(--rf-mut)]">
                                {ver.trigger.replace('_', ' ')}
                              </span>
                            </div>
                            <div className="mt-1 text-[13px] font-medium text-[var(--rf-fg)] break-words">
                              {ver.label}
                            </div>
                          </div>
                          <span
                            className="font-mono text-[11px] text-[var(--rf-mut)] whitespace-nowrap shrink-0"
                            title={new Date(ver.createdAtIso).toLocaleString()}
                          >
                            {formatRelativeTime(ver.createdAtIso)}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-2 text-[11.5px] font-mono text-[var(--rf-mut)]">
                          <span className="tabular-nums">
                            {ver.nodeCount} nodes · {ver.edgeCount} edges
                            {(nodeDelta !== 0 || edgeDelta !== 0) && (
                              <span className="ml-2 text-[var(--rf-accent)]">
                                ({nodeDelta >= 0 ? `+${nodeDelta}` : nodeDelta}n /{' '}
                                {edgeDelta >= 0 ? `+${edgeDelta}` : edgeDelta}e vs editor)
                              </span>
                            )}
                          </span>

                          <button
                            type="button"
                            onClick={() => setExpandedId(isExpanded ? null : ver.versionId)}
                            className="text-[11px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] underline"
                          >
                            {isExpanded ? 'Hide details' : 'Inspect'}
                          </button>
                        </div>

                        {isExpanded && (
                          <div className="mt-2 pt-2 border-t border-[var(--rf-line)] space-y-1.5 text-[11.5px] font-mono">
                            <div className="text-[var(--rf-mut)]">
                              Nodes:{' '}
                              <span className="text-[var(--rf-fg)]">
                                {ver.nodes.map((n) => n.data?.label || n.id).join(', ') || 'None'}
                              </span>
                            </div>
                            <div className="text-[var(--rf-mut)]">
                              In-scope:{' '}
                              <span className="text-[var(--rf-fg)]">
                                {ver.scope.inScope.join(', ') || 'Unset'}
                              </span>
                            </div>
                            <div className="text-[var(--rf-mut)]">
                              Saved at: <span className="text-[var(--rf-fg)]">{new Date(ver.createdAtIso).toLocaleString()}</span>
                            </div>
                          </div>
                        )}

                        <div className="pt-2 border-t border-[var(--rf-line)]/70 flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => void handleDelete(ver)}
                            disabled={isDeleting || isRestoring}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] text-[11.5px] text-[var(--rf-mut)] hover:text-[var(--rf-bad)] hover:border-[var(--rf-bad)]/60 disabled:opacity-40"
                          >
                            <Trash2 className="w-3 h-3" aria-hidden="true" />
                            {isDeleting ? 'Deleting...' : 'Delete'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleRestore(ver)}
                            disabled={isRestoring || isDeleting}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-accent)]/60 bg-[var(--rf-panel2)] text-[11.5px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-40"
                          >
                            <RotateCcw className="w-3 h-3" aria-hidden="true" />
                            {isRestoring ? 'Restoring...' : 'Restore to editor'}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
