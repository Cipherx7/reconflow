import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useReconStore } from '../store/useReconStore';

export function AuthAckModal() {
  const open = useReconStore((s) => s.authModalOpen);
  const workflow = useReconStore((s) => s.workflow);
  const close = useReconStore((s) => s.closeAuthAckModal);
  const acknowledgeAuthorization = useReconStore((s) => s.acknowledgeAuthorization);

  const [checked, setChecked] = useState(false);

  if (!open || !workflow) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Reconnaissance authorization acknowledgement"
    >
      <div className="w-full max-w-lg rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-4">
        <div className="flex items-start gap-3">
          <ShieldCheck className="w-5 h-5 text-[var(--rf-accent)] shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">Confirm testing authorization</h2>
            <p className="mt-1 text-[13px] text-[var(--rf-mut)] leading-relaxed">
              ReconFlow is designed exclusively for authorized reconnaissance and attack-surface management. Before executing this workflow, confirm that the scope below is authorized.
            </p>
          </div>
        </div>

        <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 font-mono text-[12px] space-y-1.5">
          <div>
            <span className="text-[var(--rf-mut)]">In-scope: </span>
            <span className="text-[var(--rf-fg)]">{workflow.scope.inScope.join(', ') || '(none)'}</span>
          </div>
          <div>
            <span className="text-[var(--rf-mut)]">Excluded: </span>
            <span className="text-[var(--rf-warn)]">{workflow.scope.outOfScope.join(', ') || '(none)'}</span>
          </div>
        </div>

        <label className="flex items-start gap-2.5 text-[13px] text-[var(--rf-fg)] cursor-pointer">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
            className="mt-1 accent-[var(--rf-accent)]"
          />
          <span>
            I am authorised to test these targets, and I understand every command is recorded in the workspace audit log with a timestamp.
          </span>
        </label>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--rf-line)]">
          <button
            type="button"
            onClick={() => {
              setChecked(false);
              close();
            }}
            className="px-3 py-1.5 rounded-md border border-[var(--rf-line)] text-[12.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!checked}
            onClick={() => {
              setChecked(false);
              void acknowledgeAuthorization();
            }}
            className="px-4 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium disabled:opacity-40"
          >
            Confirm &amp; run workflow
          </button>
        </div>
      </div>
    </div>
  );
}
