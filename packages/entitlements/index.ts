// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Entitlement Evaluation Engine (Core — shared by API & UI).
 *
 * Rules:
 *   1. Server-side enforcement ALWAYS (UI only mirrors).
 *   2. Never hold data hostage: lapsed/expired licenses fall back to Community
 *      so users can still view and export all data.
 *   3. 14-day grace period for self-hosted license expiry before Community fallback.
 */

import {
  PLANS_CONFIG,
  minimumPlanForFeature,
  type FeatureKey,
  type LimitKey,
  type PlanId,
  type PlanLimits,
} from './plans.config';

export type LicenseStatusKind = 'community' | 'valid' | 'grace' | 'expired' | 'invalid';

export interface EntitlementSubject {
  workspaceId?: string;
  orgId?: string | null;
  planId: PlanId;
  status: LicenseStatusKind;
  seats?: number;
  featuresOverride?: string[];
  limitsOverride?: Partial<PlanLimits>;
  licenseId?: string | null;
  customer?: string | null;
  expiresAt?: string | null;
  graceEndsAt?: string | null;
  source: 'community' | 'license_key' | 'subscription' | 'trial';
  trialActive?: boolean;
  bannerMessage?: string | null;
}

export const COMMUNITY_ENTITLEMENTS: EntitlementSubject = {
  planId: 'community',
  status: 'community',
  seats: 1,
  source: 'community',
  trialActive: false,
  bannerMessage: null,
};

/** Effective plan taking lapse/expiry/grace rules into account. */
export function resolveEffectivePlan(subject: EntitlementSubject): PlanId {
  if (subject.status === 'valid' || subject.status === 'grace') {
    return subject.planId;
  }
  return 'community';
}

export function hasFeature(subject: EntitlementSubject, featureKey: FeatureKey): boolean {
  const effectivePlan = resolveEffectivePlan(subject);
  if (subject.status === 'valid' || subject.status === 'grace') {
    if (subject.featuresOverride && subject.featuresOverride.includes(featureKey)) {
      return true;
    }
  }
  return Boolean(PLANS_CONFIG[effectivePlan].features[featureKey]);
}

export function limitFor(subject: EntitlementSubject, limitKey: LimitKey): number {
  const effectivePlan = resolveEffectivePlan(subject);
  if (limitKey === 'maxUsers' && typeof subject.seats === 'number' && subject.seats > 0 && (subject.status === 'valid' || subject.status === 'grace')) {
    return subject.seats;
  }
  if ((subject.status === 'valid' || subject.status === 'grace') && subject.limitsOverride?.[limitKey] !== undefined) {
    const val = subject.limitsOverride[limitKey];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
  }
  return PLANS_CONFIG[effectivePlan].limits[limitKey];
}

export interface SeatCheckResult {
  allowed: boolean;
  softWarning: boolean;
  used: number;
  limit: number;
  hardLimit: number;
  message?: string;
}

/**
 * Soft seat enforcement (C1.4): warn at 100%, block adding new members only above
 * the configurable margin. Never lock existing users out.
 */
export function checkSeatAddition(subject: EntitlementSubject, currentMemberCount: number): SeatCheckResult {
  const limit = limitFor(subject, 'maxUsers');
  const margin = limitFor(subject, 'seatSoftOverageMargin');
  const hardLimit = limit + margin;
  const nextCount = currentMemberCount + 1;

  if (nextCount > hardLimit) {
    return {
      allowed: false,
      softWarning: true,
      used: currentMemberCount,
      limit,
      hardLimit,
      message: `Seat limit reached (${currentMemberCount}/${limit} seats, overage margin ${margin}). Upgrade or add seats to invite more members.`,
    };
  }
  if (currentMemberCount >= limit) {
    return {
      allowed: true,
      softWarning: true,
      used: currentMemberCount,
      limit,
      hardLimit,
      message: `You are at ${currentMemberCount}/${limit} seats (soft grace margin allows up to ${hardLimit}).`,
    };
  }
  return { allowed: true, softWarning: false, used: currentMemberCount, limit, hardLimit };
}

export interface FeatureGateError {
  statusCode: 402 | 403;
  error: string;
  feature: FeatureKey;
  requiredPlan: PlanId;
  currentPlan: PlanId;
  upgradeUrl: string;
}

export function evaluateFeatureGate(
  subject: EntitlementSubject,
  featureKey: FeatureKey,
): { allowed: true } | { allowed: false; denial: FeatureGateError } {
  if (hasFeature(subject, featureKey)) {
    return { allowed: true };
  }
  const requiredPlan = minimumPlanForFeature(featureKey);
  const effectivePlan = resolveEffectivePlan(subject);
  return {
    allowed: false,
    denial: {
      statusCode: 402,
      error: `This feature requires the ${PLANS_CONFIG[requiredPlan].name} plan (current: ${PLANS_CONFIG[effectivePlan].name}). Your existing data remains viewable and exportable.`,
      feature: featureKey,
      requiredPlan,
      currentPlan: effectivePlan,
      upgradeUrl: '/#pricing',
    },
  };
}
