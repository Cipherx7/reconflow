// SPDX-License-Identifier: AGPL-3.0-only
// Complete local mock billing adapter for automated tests and local demos.

import crypto from 'node:crypto';
import type { BillingInterval, CurrencyCode, PlanId } from '../entitlements/plans.config';
import type {
  BillingProvider,
  BillingProviderCapabilities,
  CreateCheckoutInput,
  CreateCheckoutResult,
  NormalisedBillingEvent,
  PortalSessionResult,
  ProviderInvoice,
  ProviderSubscriptionSnapshot,
} from './types';

export class MockBillingProvider implements BillingProvider {
  readonly id = 'mock' as const;
  readonly capabilities: BillingProviderCapabilities = {
    supportsQuantitySeats: true,
    supportsImmediateProration: true,
    supportsPauseResume: true,
    supportsHostedPortal: true,
    defaultTaxMode: 'self_managed',
    verified: true,
    statusLabel: 'Verified mock adapter (tests & local demos)',
  };

  private readonly webhookSecret: string;
  private readonly subs = new Map<string, ProviderSubscriptionSnapshot>();

  constructor(webhookSecret = 'mock-webhook-secret') {
    this.webhookSecret = webhookSecret;
  }

  signMockBody(rawBody: string): string {
    return crypto.createHmac('sha256', this.webhookSecret).update(rawBody).digest('hex');
  }

  async createCheckout(input: CreateCheckoutInput): Promise<CreateCheckoutResult> {
    const subscriptionId = `sub_mock_${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date();
    const end = new Date(now.getTime() + (input.interval === 'annual' ? 365 : 30) * 86400_000);
    this.subs.set(subscriptionId, {
      subscriptionId,
      planId: input.planId,
      interval: input.interval,
      seats: Math.max(1, input.seats),
      status: 'active',
      currentPeriodStart: now.toISOString(),
      currentPeriodEnd: end.toISOString(),
      cancelAtPeriodEnd: false,
      updatedAt: now.toISOString(),
    });
    return {
      provider: 'mock',
      mode: 'hosted_url',
      subscriptionId,
      checkoutUrl: `${input.returnUrl}?mockCheckout=${encodeURIComponent(subscriptionId)}&plan=${input.planId}&interval=${input.interval}&seats=${input.seats}`,
      currency: input.currency,
      planId: input.planId,
      interval: input.interval,
      seats: Math.max(1, input.seats),
      appliesNote: 'Mock checkout — no real charge is created.',
    };
  }

  async createPortalSession(_orgId: string, subscriptionId: string, returnUrl: string): Promise<PortalSessionResult> {
    return { provider: 'mock', url: `${returnUrl}?mockPortal=${encodeURIComponent(subscriptionId)}` };
  }

  async fetchSubscription(subscriptionId: string): Promise<ProviderSubscriptionSnapshot> {
    const existing = this.subs.get(subscriptionId);
    if (existing) return existing;
    return {
      subscriptionId,
      seats: 1,
      status: 'active',
      cancelAtPeriodEnd: false,
      updatedAt: new Date().toISOString(),
    };
  }

  async cancel(subscriptionId: string, options?: { atPeriodEnd?: boolean }): Promise<ProviderSubscriptionSnapshot> {
    const prev = await this.fetchSubscription(subscriptionId);
    const next: ProviderSubscriptionSnapshot = {
      ...prev,
      status: options?.atPeriodEnd === false ? 'canceled' : prev.status,
      cancelAtPeriodEnd: options?.atPeriodEnd !== false,
      updatedAt: new Date().toISOString(),
    };
    this.subs.set(subscriptionId, next);
    return next;
  }

  async pause(subscriptionId: string): Promise<ProviderSubscriptionSnapshot> {
    const prev = await this.fetchSubscription(subscriptionId);
    const next: ProviderSubscriptionSnapshot = { ...prev, status: 'paused', updatedAt: new Date().toISOString() };
    this.subs.set(subscriptionId, next);
    return next;
  }

  async resume(subscriptionId: string): Promise<ProviderSubscriptionSnapshot> {
    const prev = await this.fetchSubscription(subscriptionId);
    const next: ProviderSubscriptionSnapshot = { ...prev, status: 'active', updatedAt: new Date().toISOString() };
    this.subs.set(subscriptionId, next);
    return next;
  }

  async changeSeats(
    subscriptionId: string,
    seats: number,
    options?: { scheduleChangeAt?: 'now' | 'cycle_end' },
  ): Promise<{ snapshot: ProviderSubscriptionSnapshot; appliesLabel: 'applies now' | 'applies at renewal' }> {
    const prev = await this.fetchSubscription(subscriptionId);
    const next: ProviderSubscriptionSnapshot = {
      ...prev,
      seats: Math.max(1, Math.floor(seats)),
      updatedAt: new Date().toISOString(),
    };
    this.subs.set(subscriptionId, next);
    return {
      snapshot: next,
      appliesLabel: options?.scheduleChangeAt === 'cycle_end' ? 'applies at renewal' : 'applies now',
    };
  }

  parseWebhook(
    rawBody: Buffer | string,
    headers: Record<string, string | string[] | undefined>,
  ): { valid: boolean; reason?: string; events: NormalisedBillingEvent[] } {
    const text = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
    const sig = String(headers['x-mock-signature'] ?? headers['X-Mock-Signature'] ?? '');
    const expected = this.signMockBody(text);
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (!sig || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { valid: false, reason: 'Invalid x-mock-signature.', events: [] };
    }
    const payload = JSON.parse(text) as {
      eventId?: string;
      type?: NormalisedBillingEvent['type'];
      orgId?: string;
      subscriptionId?: string;
      paymentId?: string;
      planId?: PlanId;
      interval?: BillingInterval;
      seats?: number;
      currency?: CurrencyCode;
      amountMinor?: number;
      currentPeriodEnd?: string;
    };
    if (!payload.eventId || !payload.type) {
      return { valid: false, reason: 'Missing eventId or type.', events: [] };
    }
    return {
      valid: true,
      events: [
        {
          eventId: payload.eventId,
          provider: 'mock',
          providerEventName: payload.type,
          type: payload.type,
          occurredAt: new Date().toISOString(),
          orgId: payload.orgId,
          subscriptionId: payload.subscriptionId,
          paymentId: payload.paymentId,
          planId: payload.planId,
          interval: payload.interval,
          seats: payload.seats,
          currency: payload.currency,
          amountMinor: payload.amountMinor,
          currentPeriodEnd: payload.currentPeriodEnd,
          rawSummary: { mock: true, type: payload.type },
        },
      ],
    };
  }

  async listInvoices(_orgId: string, _subscriptionId: string): Promise<ProviderInvoice[]> {
    return [];
  }
}
