// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { ExternalLink, Lock, X } from 'lucide-react';
import {
  FEATURE_DESCRIPTIONS,
  PLANS_CONFIG,
  minimumPlanForFeature,
  type FeatureKey,
} from '../../packages/entitlements/plans.config';
import { getPricingUrl } from '../client/runtimeConfig';

/**
 * Compact locked-feature indicator with no prices, no trials, and no upsell banners.
 * Links externally to the website pricing page via PRICING_URL.
 */
export function LockedFeatureTrigger({ feature, compact = false }: { feature: FeatureKey; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const requiredPlan = minimumPlanForFeature(feature);
  const meta = FEATURE_DESCRIPTIONS[feature];
  const planName = PLANS_CONFIG[requiredPlan].name;
  const pricingUrl = getPricingUrl();

  return (
    <div className="relative inline-block">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        data-testid={`locked-feature-${feature}`}
        className={`inline-flex items-center gap-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:border-[var(--rf-accent)]/60 transition-colors ${
          compact ? 'px-1.5 py-0.5 text-[10.5px] font-mono' : 'px-2.5 py-1 text-[11.5px]'
        }`}
        aria-expanded={open}
        aria-label={`${meta.title} requires ${planName}`}
      >
        <Lock className="w-3 h-3 shrink-0" aria-hidden="true" />
        <span>{planName}</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={`${meta.title} availability`}
          className="absolute left-0 top-[calc(100%+6px)] z-50 w-64 rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-3.5 shadow-xl space-y-2 text-[12px]"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="font-semibold text-[var(--rf-fg)]">{meta.title}</div>
              <div className="font-mono text-[10.5px] text-[var(--rf-mut)]">Plan: {planName}</div>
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
          <p className="text-[var(--rf-mut)] leading-relaxed">{meta.summary}</p>
          <a
            href={pricingUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => setOpen(false)}
            data-testid={`locked-feature-learn-more-${feature}`}
            className="inline-flex items-center justify-center gap-1.5 w-full py-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11.5px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
          >
            Learn more
            <ExternalLink className="w-3 h-3" aria-hidden="true" />
          </a>
        </div>
      )}
    </div>
  );
}
