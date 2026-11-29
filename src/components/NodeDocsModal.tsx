import { useEffect } from 'react';
import { BookOpen, X } from 'lucide-react';
import type { ReconNodePlugin } from '../shared/types';

export function NodeDocsModal({
  plugin,
  onClose,
}: {
  plugin: ReconNodePlugin | null;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!plugin) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [plugin, onClose]);

  if (!plugin) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`${plugin.label} manual`}
      data-testid="node-docs-modal"
    >
      <div
        className="w-full max-w-xl max-h-[85vh] flex flex-col rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-[var(--rf-line)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <BookOpen className="w-4 h-4 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="font-mono text-[14.5px] font-semibold text-[var(--rf-fg)] truncate">
                {plugin.label} — manual
              </h2>
              <div className="font-mono text-[11px] text-[var(--rf-mut)]">
                {plugin.category} · {plugin.docs.man}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close manual"
            className="p-1 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-[13px]">
          <p className="text-[var(--rf-fg)] leading-relaxed">{plugin.description}</p>

          <div className="grid grid-cols-2 gap-3 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 font-mono text-[11.5px]">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-[var(--rf-mut)] mb-1">Inputs</div>
              {plugin.inputs.length === 0 ? (
                <div className="text-[var(--rf-mut)]">None (source node)</div>
              ) : (
                plugin.inputs.map((p) => (
                  <div key={p.id} className="text-[var(--rf-fg)]">
                    {p.label} ({p.type})
                  </div>
                ))
              )}
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-[var(--rf-mut)] mb-1">Outputs</div>
              {plugin.outputs.length === 0 ? (
                <div className="text-[var(--rf-mut)]">Terminal sink</div>
              ) : (
                plugin.outputs.map((p) => (
                  <div key={p.id} className="text-[var(--rf-fg)]">
                    {p.label} ({p.type})
                  </div>
                ))
              )}
            </div>
          </div>

          {plugin.docs.help && (
            <div className="space-y-1.5">
              <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--rf-mut)]">
                Reference &amp; data contract
              </div>
              <p className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 text-[12.5px] text-[var(--rf-fg)] leading-relaxed whitespace-pre-wrap">
                {plugin.docs.help}
              </p>
            </div>
          )}

          {plugin.docs.example && (
            <div className="space-y-1.5">
              <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--rf-mut)]">
                Example
              </div>
              <pre className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-code)] text-[var(--rf-code-fg)] p-3 font-mono text-[11.5px] whitespace-pre-wrap leading-relaxed overflow-x-auto">
                {plugin.docs.example}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
