// SPDX-License-Identifier: AGPL-3.0-only
// Billing provider factory selected by `BILLING_PROVIDER`.

import type { BillingProvider, BillingProviderId } from './types';
import { MockBillingProvider } from './mock';
import { RazorpayBillingProvider } from './razorpay';
import {
  DodoPaymentsSkeletonProvider,
  LemonSqueezySkeletonProvider,
  PaddleSkeletonProvider,
  StripeSkeletonProvider,
} from './skeletons';

export * from './types';
export * from './invoicing';
export * from './mock';
export * from './razorpay';

function parseProductIds(raw?: string): Record<string, string> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return Object.fromEntries(
        Object.entries(parsed as Record<string, unknown>).filter(([, v]) => typeof v === 'string') as Array<[string, string]>,
      );
    }
  } catch {
    // ignore malformed json
  }
  return {};
}

export function createBillingProvider(env: NodeJS.ProcessEnv = process.env): BillingProvider {
  const providerId = ((env.BILLING_PROVIDER || 'mock').trim().toLowerCase()) as BillingProviderId;
  const webhookSecret = env.BILLING_WEBHOOK_SECRET || env.RAZORPAY_WEBHOOK_SECRET || 'mock-webhook-secret';
  switch (providerId) {
    case 'razorpay':
      return new RazorpayBillingProvider({
        keyId: env.RAZORPAY_KEY_ID || '',
        keySecret: env.RAZORPAY_KEY_SECRET || env.BILLING_API_KEY || '',
        webhookSecret: env.RAZORPAY_WEBHOOK_SECRET || env.BILLING_WEBHOOK_SECRET || '',
        productIds: parseProductIds(env.BILLING_PRODUCT_IDS),
      });
    case 'paddle':
      return new PaddleSkeletonProvider(webhookSecret);
    case 'lemonsqueezy':
      return new LemonSqueezySkeletonProvider(webhookSecret);
    case 'dodopayments':
      return new DodoPaymentsSkeletonProvider(webhookSecret);
    case 'stripe':
      return new StripeSkeletonProvider(webhookSecret);
    case 'mock':
    default:
      return new MockBillingProvider(webhookSecret);
  }
}
