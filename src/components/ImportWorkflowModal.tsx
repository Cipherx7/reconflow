import { useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileJson, ServerOff, Upload, X } from 'lucide-react';
import { parseAndPreviewWorkflowImport } from '../shared/envelope';
import { useReconStore } from '../store/useReconStore';

export function ImportWorkflowModal() {
  const open = useReconStore((s) => s.importWorkflowModalOpen);
  const setOpen = useReconStore((s) => s.setImportWorkflowModalOpen);
  const importWorkflowFromJson = useReconStore((s) => s.importWorkflowFromJson);
  const openWorkflow = useReconStore((s) => s.openWorkflow);

  const [rawJson, setRawJson] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const preview = useMemo(() => {
    if (!rawJson.trim()) return null;
    return parseAndPreviewWorkflowImport(rawJson);
  }, [rawJson]);

  if (!open) return null;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setSubmitError(null);
    void file.text().then((text) => setRawJson(text));
    e.target.value = '';
  };

  const handleClose = () => {
    if (busy) return;
    setOpen(false);
    setSubmitError(null);
  };

  const handleImport = async () => {
    if (!preview?.valid) return;
    setBusy(true);
    setSubmitError(null);
    try {
      const { workflow } = await importWorkflowFromJson(rawJson);
      setRawJson('');
      setFileName(null);
      await openWorkflow(workflow.id, 'graph');
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Failed to import workflow');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4"
      onClick={handleClose}
      role="dialog"
      aria-modal="true"
      aria-label="Import workflow"
      data-testid="import-workflow-modal"
    >
      <div
        className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-[var(--rf-line)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <FileJson className="w-4 h-4 text-[var(--rf-accent)]" aria-hidden="true" />
            <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">Import workflow</h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close import modal"
            className="text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[12.5px] text-[var(--rf-mut)]">
              Upload a ReconFlow JSON export or paste JSON below. Importing always creates a new workflow.
            </p>
            <div>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
              >
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                Choose JSON file
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={handleFileChange}
              />
            </div>
          </div>

          {fileName && (
            <div className="font-mono text-[11.5px] text-[var(--rf-accent)]">
              Loaded file: {fileName}
            </div>
          )}

          <textarea
            rows={8}
            value={rawJson}
            onChange={(e) => {
              setRawJson(e.target.value);
              setSubmitError(null);
            }}
            placeholder='{"name": "Acme Recon", "nodes": [...], "edges": [...], "scope": {"inScope": ["*.example.com"]}}'
            aria-label="Workflow JSON"
            data-testid="import-workflow-textarea"
            className="w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 font-mono text-[12px] text-[var(--rf-fg)] placeholder:text-[var(--rf-mut)]/60 focus:border-[var(--rf-accent)] focus:outline-none"
          />

          {submitError && (
            <div className="rounded-md border border-[var(--rf-bad)]/60 bg-[var(--rf-bad)]/10 px-3 py-2 text-[12px] text-[var(--rf-bad)]">
              {submitError}
            </div>
          )}

          {preview && !preview.valid && (
            <div
              data-testid="import-validation-errors"
              className="rounded-md border border-[var(--rf-bad)]/60 bg-[var(--rf-bad)]/10 p-3 space-y-1 text-[12px] text-[var(--rf-bad)]"
            >
              <div className="font-medium">Validation failed</div>
              <div className="font-mono text-[11.5px]">{preview.error ?? 'Invalid workflow JSON'}</div>
            </div>
          )}

          {preview?.valid && preview.preview && (
            <div
              data-testid="import-preview-card"
              className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--rf-fg)]">
                  <CheckCircle2 className="w-4 h-4 text-[var(--rf-ok)]" aria-hidden="true" />
                  <span>{preview.preview.name}</span>
                </div>
                <span className="font-mono text-[11.5px] text-[var(--rf-mut)] tabular-nums">
                  {preview.preview.nodeCount} nodes · {preview.preview.edgeCount} edges
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[12px]">
                <div>
                  <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--rf-mut)] mb-1">
                    Tools &amp; nodes used
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {preview.preview.toolsUsed.length > 0 ? (
                      preview.preview.toolsUsed.map((t) => (
                        <span
                          key={t}
                          className="px-2 py-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] font-mono text-[11px] text-[var(--rf-fg)]"
                        >
                          {t}
                        </span>
                      ))
                    ) : (
                      <span className="text-[var(--rf-mut)]">No tool nodes</span>
                    )}
                  </div>
                </div>
                <div>
                  <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--rf-mut)] mb-1">
                    Scope
                  </div>
                  <div className="font-mono text-[11.5px] text-[var(--rf-fg)]">
                    In: {preview.preview.scopeIn.length > 0 ? preview.preview.scopeIn.join(', ') : 'Unset'}
                  </div>
                  {preview.preview.scopeOut.length > 0 && (
                    <div className="font-mono text-[11.5px] text-[var(--rf-mut)]">
                      Out: {preview.preview.scopeOut.join(', ')}
                    </div>
                  )}
                </div>
              </div>

              {preview.preview.unknownNodeTypes.length > 0 && (
                <div
                  data-testid="import-unknown-nodes-warning"
                  className="rounded border border-[var(--rf-warn)]/60 bg-[var(--rf-warn)]/10 px-3 py-2 flex items-start gap-2 text-[12px] text-[var(--rf-warn)]"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <div>
                    Unknown node type(s) detected:{' '}
                    <span className="font-mono font-medium">{preview.preview.unknownNodeTypes.join(', ')}</span>. You can still
                    import the graph, but unrecognized nodes cannot execute until replaced.
                  </div>
                </div>
              )}

              <div className="flex items-center gap-2 text-[11.5px] text-[var(--rf-mut)] pt-1 border-t border-[var(--rf-line)]">
                <ServerOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>
                  All server bindings are reset to &quot;choose a server&quot; on import. Exports never contain server
                  secrets.
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-[var(--rf-line)] bg-[var(--rf-bg)]/50 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={handleClose}
            disabled={busy}
            className="px-3.5 py-1.5 rounded-md border border-[var(--rf-line)] text-[12.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || !preview?.valid}
            onClick={() => void handleImport()}
            data-testid="confirm-import-workflow-btn"
            className="px-4 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-45"
          >
            {busy ? 'Importing...' : 'Create workflow from JSON'}
          </button>
        </div>
      </div>
    </div>
  );
}
