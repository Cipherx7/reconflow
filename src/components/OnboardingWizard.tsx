import { useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronRight, RefreshCw, X, AlertTriangle, Loader2 } from 'lucide-react';
import { useReconStore } from '../store/useReconStore';

export function OnboardingWizard() {
  const serverId = useReconStore((s) => s.onboardingModalServerId);
  const servers = useReconStore((s) => s.servers);
  const sessions = useReconStore((s) => s.onboardingSessions);
  const setOnboardingModalServerId = useReconStore((s) => s.setOnboardingModalServerId);
  const startOnboarding = useReconStore((s) => s.startOnboarding);

  const [expandedStep, setExpandedStep] = useState<string | null>(null);

  if (!serverId) return null;
  const server = servers.find((s) => s.id === serverId);
  const session = sessions[serverId];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOnboardingModalServerId(null);
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Server onboarding wizard"
    >
      <div
        className="w-full max-w-2xl max-h-[86vh] flex flex-col rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[var(--rf-line)] flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">
              Server onboarding — <span className="font-mono">{server?.name ?? serverId}</span>
            </h2>
            <p className="text-[12px] text-[var(--rf-mut)] mt-0.5 font-mono">
              {server ? `${server.username}@${server.host}:${server.port}` : ''}
              {session ? ` · ${session.status}` : ' · preparing'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setOnboardingModalServerId(null)}
            aria-label="Close onboarding wizard"
            className="p-1.5 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Checklist */}
        <div className="flex-1 overflow-y-auto p-5">
          {!session ? (
            <div className="py-10 text-center text-[13px] text-[var(--rf-mut)]">
              Connecting to onboarding stream...
            </div>
          ) : (
            <ol className="divide-y divide-[var(--rf-line)]">
              {session.steps.map((step) => {
                const isOpen = expandedStep === step.id || step.status === 'failed';
                return (
                  <li key={step.id} className="py-3 first:pt-0 last:pb-0">
                    <div className="flex items-start justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => setExpandedStep(isOpen ? null : step.id)}
                        className="flex items-start gap-2.5 text-left flex-1 min-w-0 group"
                      >
                        <span className="mt-0.5 shrink-0">
                          {step.status === 'done' ? (
                            <CheckCircle2 className="w-4 h-4 text-[var(--rf-ok)]" aria-hidden="true" />
                          ) : step.status === 'running' ? (
                            <Loader2 className="w-4 h-4 text-[var(--rf-warn)] animate-spin" aria-hidden="true" />
                          ) : step.status === 'failed' ? (
                            <AlertTriangle className="w-4 h-4 text-[var(--rf-bad)]" aria-hidden="true" />
                          ) : (
                            <span className="inline-block w-4 h-4 rounded-full border-2 border-[var(--rf-line)]" />
                          )}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-medium text-[var(--rf-fg)] flex items-center gap-1.5">
                            <span className="font-mono text-[11.5px] text-[var(--rf-mut)]">0{step.index + 1}.</span>
                            <span className="truncate">{step.title}</span>
                          </div>
                          <div className="mt-0.5 font-mono text-[11.5px] text-[var(--rf-mut)] truncate">
                            {step.summary}
                          </div>
                        </div>
                      </button>

                      <div className="flex items-center gap-2 shrink-0">
                        {step.durationMs !== null && (
                          <span className="font-mono text-[11px] text-[var(--rf-mut)] tabular-nums">
                            {(step.durationMs / 1000).toFixed(2)}s
                          </span>
                        )}
                        {(step.status === 'failed' || step.status === 'done') && session.status !== 'running' && (
                          <button
                            type="button"
                            onClick={() => void startOnboarding(serverId, step.index)}
                            title={`Retry from step ${step.index + 1}`}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--rf-line)] text-[11px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                          >
                            <RefreshCw className="w-3 h-3" aria-hidden="true" />
                            Retry
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setExpandedStep(isOpen ? null : step.id)}
                          aria-label={isOpen ? `Collapse logs for ${step.title}` : `Expand logs for ${step.title}`}
                          className="p-1 text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                        >
                          {isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>

                    {step.fixHint && (
                      <div className="mt-2 ml-6 rounded border border-[var(--rf-warn)]/40 bg-[var(--rf-warn)]/10 px-2.5 py-1.5 text-[12px] text-[var(--rf-warn)]">
                        Fix hint: {step.fixHint}
                      </div>
                    )}

                    {isOpen && step.logs.length > 0 && (
                      <pre className="mt-2 ml-6 rounded bg-[var(--rf-code)] text-[var(--rf-code-fg)] p-2.5 font-mono text-[11px] leading-relaxed overflow-x-auto max-h-44 whitespace-pre-wrap">
                        {step.logs.join('\n')}
                      </pre>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[var(--rf-line)] flex items-center justify-between gap-3 bg-[var(--rf-bg)]">
          <span className="text-[12px] text-[var(--rf-mut)]">
            Idempotent script: safe to re-run at any time.
          </span>
          <div className="flex items-center gap-2">
            {session?.status !== 'running' && (
              <button
                type="button"
                onClick={() => void startOnboarding(serverId, 0)}
                className="px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12.5px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
              >
                Re-run all steps
              </button>
            )}
            <button
              type="button"
              onClick={() => setOnboardingModalServerId(null)}
              className="px-3.5 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
