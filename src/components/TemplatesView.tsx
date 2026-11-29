import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { useReconStore } from '../store/useReconStore';

export function TemplatesView() {
  const templates = useReconStore((s) => s.templates);
  const createWorkflow = useReconStore((s) => s.createWorkflow);
  const openWorkflow = useReconStore((s) => s.openWorkflow);
  const setToast = useReconStore((s) => s.setToast);

  const [creatingId, setCreatingId] = useState<string | null>(null);

  const handleUseTemplate = async (tpl: (typeof templates)[number]) => {
    setCreatingId(tpl.id);
    try {
      const wf = await createWorkflow({
        name: tpl.name,
        description: tpl.description,
        templateId: tpl.id,
      });
      await openWorkflow(wf.id, 'graph');
    } catch (err) {
      setToast({
        kind: 'err',
        message: err instanceof Error ? err.message : 'Failed to create workflow from template.',
      });
    } finally {
      setCreatingId(null);
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-6">
      <div className="max-w-5xl mx-auto space-y-5">
        <div className="border-b border-[var(--rf-line)] pb-4">
          <h1 className="text-[18px] font-semibold text-[var(--rf-fg)]">Reconnaissance templates</h1>
          <p className="mt-1 text-[13px] text-[var(--rf-mut)]">
            Pre-built, non-intrusive recon pipelines. Choosing a template creates a new workflow with unbound servers ready for you to assign.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {templates.map((tpl) => (
            <div
              key={tpl.id}
              className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 flex flex-col justify-between gap-4"
            >
              <div className="space-y-2.5">
                <div className="flex items-baseline justify-between gap-2">
                  <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">{tpl.name}</h2>
                  <span className="font-mono text-[11.5px] text-[var(--rf-mut)]">
                    {tpl.category} · {tpl.estimatedTime}
                  </span>
                </div>
                <p className="text-[13px] text-[var(--rf-mut)] leading-relaxed">{tpl.description}</p>

                {/* Node Flow Summary */}
                <div className="pt-2 border-t border-[var(--rf-line)]">
                  <div className="font-mono text-[11px] text-[var(--rf-mut)] mb-1.5">
                    Pipeline ({tpl.nodes.length} nodes)
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11.5px] text-[var(--rf-fg)]">
                    {tpl.nodes.map((n, idx) => (
                      <span key={n.id} className="inline-flex items-center gap-1">
                        <span>{n.data.label}</span>
                        {idx < tpl.nodes.length - 1 && (
                          <span className="text-[var(--rf-mut)]" aria-hidden="true">→</span>
                        )}
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end">
                <button
                  type="button"
                  disabled={creatingId !== null}
                  onClick={() => void handleUseTemplate(tpl)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-50"
                >
                  {creatingId === tpl.id ? 'Creating…' : 'Create from template'}
                  <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
