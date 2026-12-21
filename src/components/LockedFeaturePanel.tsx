// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { Lock, X } from 'lucide-react';
import {
  FEATURE_DESCRIPTIONS,
  PLANS_CONFIG,
  minimumPlanForFeature,
  type FeatureKey,
} from '../../packages/entitlements/plans.config';
import { useReconStore } from '../store/useReconStore';

/**
 * Compact locked-feature chip that stays visible (no dark patterns, no nagging pop-ups).
 */
export function LockedFeatureTrigger({ feature, compact = false }: { feature: FeatureKey; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const setView = useReconStore((s) => s.setView);
  const requiredPlan = minimumPlanForFeature(feature);
  const meta = FEATURE_DESCRIPTIONS[feature];
  const planName = PLANS_CONFIG[requiredPlan].name;

  return (
    <div className="relative inline-block">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center gap-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:border-[var(--rf-accent)]/60 transition-colors ${
          compact ? 'px-1.5 py-0.5 text-[10.5px] font-mono' : 'px-2.5 py-1 text-[11.5px]'
        }`}
        aria-expanded={open}
      >
        <Lock className="w-3 h-3 shrink-0" aria-hidden="true" />
        <span>{compact ? planName : `${meta.title} · ${planName}`}</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={`${meta.title} plan details`}
          className="absolute left-0 top-[calc(100%+6px)] z-50 w-72 rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-3.5 shadow-xl space-y-2 text-[12px]"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="font-semibold text-[var(--rf-fg)]">{meta.title}</div>
              <div className="font-mono text-[10.5px] text-[var(--rf-accent)]">Included in {planName}</div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close"
              className="text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <p className="text-[var(--rf-mut)]">{meta.summary}</p>
          <div className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2 py-1 font-mono text-[10.5px] text-[var(--rf-fg)]">
            {meta.example}
          </div>
          <div className="flex items-center gap-2 pt-1">
            {requiredPlan === 'team' && (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setView('pricing');
                }}
                className="flex-1 py-1.5 rounded bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[11.5px] font-medium"
              >
                Start trial
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setView('pricing');
              }}
              className="flex-1 py-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11.5px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
            >
              See plans
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Shown once and dismissible (no nagging, no countdown timers).
 */
export function MomentPromptBanner({
  promptKey,
  message,
  ctaLabel = 'See plans',
}: {
  promptKey: string;
  message: string;
  ctaLabel?: string;
}) {
  const storageKey = `reconflow:prompt-dismissed:${promptKey}`;
  const setView = useReconStore((s) => s.setView);
  const [dismissed, setDismissed] = useState(() => {
    try {
      return window.localStorage.getItem(storageKey) === '1';
    } catch {
      return false;
    }
  });

  if (dismissed) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(storageKey, '1');
    } catch {
      // ignore storage failure
    }
  };

  return (
    <div className="rounded-md border border-[var(--rf-accent)]/40 bg-[var(--rf-accent)]/10 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[12px]">
      <span className="text-[var(--rf-fg)]">{message}</span>
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={() => setView('pricing')}
          className="text-[var(--rf-accent)] font-medium hover:underline"
        >
          {ctaLabel}
        </button>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss tip"
          className="text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
