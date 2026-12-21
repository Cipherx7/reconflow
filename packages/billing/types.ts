// SPDX-License-Identifier: AGPL-3.0-only
// Provider-neutral billing contracts, normalised webhook events, and tax/invoice types.

import type { BillingInterval, CurrencyCode, PlanId } from '../entitlements/plans.config';

export type BillingProviderId =
  | 'mock'
  | 'razorpay'
  | 'paddle'
  | 'lemonsqueezy'
  | 'dodopayments'
  | 'stripe';

export type TaxMode = 'merchant_of_record' | 'self_managed';

export type SubscriptionStatus =
  | 'trialing'
  | 'authenticated'
  | 'active'
  | 'pending'
  | 'halted'
  | 'paused'
  | 'canceled'
  | 'completed';

export type NormalisedBillingEventType =
  | 'subscription.created'
  | 'subscription.updated'
  | 'subscription.canceled'
  | 'subscription.past_due'
  | 'subscription.resumed'
  | 'payment.succeeded'
  | 'payment.failed'
  | 'refund.created'
  | 'dispute.opened';

export interface NormalisedBillingEvent {
  eventId: string;
  provider: BillingProviderId;
  providerEventName: string;
  type: NormalisedBillingEventType;
  occurredAt: string;
  orgId?: string;
  subscriptionId?: string;
  paymentId?: string;
  refundId?: string;
  planId?: PlanId;
  interval?: BillingInterval;
  seats?: number;
  currency?: CurrencyCode;
  amountMinor?: number;
  status?: SubscriptionStatus;
  currentPeriodStart?: string;
  currentPeriodEnd?: string;
  cancelAtPeriodEnd?: boolean;
  /** True when the caller should re-fetch the authoritative subscription state (tolerates out-of-order events). */
  requiresRefetch?: boolean;
  rawSummary: Record<string, unknown>;
}

export interface CreateCheckoutInput {
  orgId: string;
  planId: PlanId;
  interval: BillingInterval;
  seats: number;
  currency: CurrencyCode;
  customerEmail?: string;
  returnUrl: string;
}

export interface CreateCheckoutResult {
  provider: BillingProviderId;
  mode: 'hosted_url' | 'razorpay_checkout';
  subscriptionId: string;
  checkoutUrl: string;
  /** Public key ID safe to send to browser (NEVER secret key). */
  publicKeyId?: string;
  shortUrl?: string;
  currency: CurrencyCode;
  planId: PlanId;
  interval: BillingInterval;
  seats: number;
  appliesNote: string;
}

export interface PortalSessionResult {
  provider: BillingProviderId;
  url: string;
  note?: string;
}

export interface ProviderInvoice {
  id: string;
  amountMinor: number;
  currency: CurrencyCode;
  status: 'paid' | 'open' | 'refunded' | 'failed';
  issuedAt: string;
  paymentId?: string;
  downloadUrl?: string;
}

export interface ProviderSubscriptionSnapshot {
  subscriptionId: string;
  planId?: PlanId;
  interval?: BillingInterval;
  seats: number;
  status: SubscriptionStatus;
  currentPeriodStart?: string;
  currentPeriodEnd?: string;
  cancelAtPeriodEnd: boolean;
  shortUrl?: string;
  updatedAt: string;
}

export interface BillingProviderCapabilities {
  supportsQuantitySeats: boolean;
  supportsImmediateProration: boolean;
  supportsPauseResume: boolean;
  supportsHostedPortal: boolean;
  defaultTaxMode: TaxMode;
  verified: boolean;
  statusLabel: string;
}

export interface BillingProvider {
  readonly id: BillingProviderId;
  readonly capabilities: BillingProviderCapabilities;
  createCheckout(input: CreateCheckoutInput): Promise<CreateCheckoutResult>;
  createPortalSession(orgId: string, subscriptionId: string, returnUrl: string): Promise<PortalSessionResult>;
  cancel(subscriptionId: string, options?: { atPeriodEnd?: boolean }): Promise<ProviderSubscriptionSnapshot>;
  pause?(subscriptionId: string): Promise<ProviderSubscriptionSnapshot>;
  resume?(subscriptionId: string): Promise<ProviderSubscriptionSnapshot>;
  changeSeats(
    subscriptionId: string,
    seats: number,
    options?: { scheduleChangeAt?: 'now' | 'cycle_end' },
  ): Promise<{ snapshot: ProviderSubscriptionSnapshot; appliesLabel: 'applies now' | 'applies at renewal' }>;
  fetchSubscription?(subscriptionId: string): Promise<ProviderSubscriptionSnapshot>;
  parseWebhook(
    rawBody: Buffer | string,
    headers: Record<string, string | string[] | undefined>,
  ): { valid: boolean; reason?: string; events: NormalisedBillingEvent[] };
  listInvoices(orgId: string, subscriptionId: string): Promise<ProviderInvoice[]>;
}
