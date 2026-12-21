// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Razorpay Billing Adapter (Primary Gateway — India & International).
 *
 * Built from official Razorpay API & Webhook docs:
 *   - POST   /v1/subscriptions               (supports `quantity` for seats)
 *   - GET    /v1/subscriptions/:id           (authoritative state refetch for out-of-order events)
 *   - PATCH  /v1/subscriptions/:id           (`quantity`, `schedule_change_at: "now" | "cycle_end"`)
 *   - POST   /v1/subscriptions/:id/cancel    (`cancel_at_cycle_end: 1 | 0`)
 *   - POST   /v1/subscriptions/:id/pause     (`pause_at: "now"`)
 *   - POST   /v1/subscriptions/:id/resume    (`resume_at: "now"`)
 *   - GET    /v1/settlements
 *   - Webhook signature: `X-Razorpay-Signature` HMAC-SHA256 hex digest over exact raw body
 *   - Webhook idempotency: `x-razorpay-event-id`
 */

import crypto from 'node:crypto';
import type { BillingInterval, CurrencyCode, PlanId } from '../entitlements/plans.config';
import type {
  BillingProvider,
  BillingProviderCapabilities,
  CreateCheckoutInput,
  CreateCheckoutResult,
  NormalisedBillingEvent,
  NormalisedBillingEventType,
  PortalSessionResult,
  ProviderInvoice,
  ProviderSubscriptionSnapshot,
  SubscriptionStatus,
} from './types';

export const RAZORPAY_HALTED_GRACE_DAYS = 7;

export interface RazorpayAdapterConfig {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  productIds: Record<string, string>; // e.g. { "team:monthly:INR": "plan_xxx", "team:annual:USD": "plan_yyy" }
  apiBaseUrl?: string;
}

function getHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return undefined;
}

export function verifyRazorpaySignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  webhookSecret: string,
): boolean {
  if (!signatureHeader || !webhookSecret) return false;
  const buf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
  const expectedHex = crypto.createHmac('sha256', webhookSecret).update(buf).digest('hex');
  const expected = Buffer.from(expectedHex, 'utf8');
  const provided = Buffer.from(signatureHeader.trim().toLowerCase(), 'utf8');
  if (expected.length !== provided.length) return false;
  return crypto.timingSafeEqual(expected, provided);
}

const RAZORPAY_STATUS_MAP: Record<string, SubscriptionStatus> = {
  created: 'trialing',
  authenticated: 'authenticated',
  active: 'active',
  pending: 'pending',
  halted: 'halted',
  paused: 'paused',
  cancelled: 'canceled',
  completed: 'completed',
};

const RAZORPAY_EVENT_MAP: Record<string, NormalisedBillingEventType> = {
  'subscription.authenticated': 'subscription.created',
  'subscription.activated': 'subscription.created',
  'subscription.charged': 'payment.succeeded',
  'subscription.completed': 'subscription.canceled',
  'subscription.updated': 'subscription.updated',
  'subscription.pending': 'subscription.past_due',
  'subscription.halted': 'subscription.past_due',
  'subscription.cancelled': 'subscription.canceled',
  'subscription.paused': 'subscription.updated',
  'subscription.resumed': 'subscription.resumed',
  'payment.captured': 'payment.succeeded',
  'payment.failed': 'payment.failed',
  'refund.created': 'refund.created',
  'payment.dispute.created': 'dispute.opened',
};

export class RazorpayBillingProvider implements BillingProvider {
  readonly id = 'razorpay' as const;
  readonly capabilities: BillingProviderCapabilities = {
    supportsQuantitySeats: true,
    supportsImmediateProration: false, // Razorpay recommends cycle_end for predictable plan/seat adjustments
    supportsPauseResume: true,
    supportsHostedPortal: false, // Use Razorpay subscription short_url / authenticated update flow
    defaultTaxMode: 'self_managed',
    verified: true,
    statusLabel: 'Primary adapter (official API/Webhook docs; verify with live/test keys before launch)',
  };

  private readonly apiBase: string;
  private readonly cfg: RazorpayAdapterConfig;

  constructor(cfg: RazorpayAdapterConfig) {
    this.cfg = cfg;
    this.apiBase = (cfg.apiBaseUrl || 'https://api.razorpay.com').replace(/\/+$/, '');
  }

  private authHeader(): string {
    return `Basic ${Buffer.from(`${this.cfg.keyId}:${this.cfg.keySecret}`).toString('base64')}`;
  }

  private resolvePlanId(planId: PlanId, interval: BillingInterval, currency: CurrencyCode): string {
    const specific = this.cfg.productIds[`${planId}:${interval}:${currency}`];
    if (specific) return specific;
    const generic = this.cfg.productIds[`${planId}:${interval}`];
    if (generic) return generic;
    throw new Error(
      `Missing Razorpay plan ID in BILLING_PRODUCT_IDS for "${planId}:${interval}:${currency}".`,
    );
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (!this.cfg.keyId || !this.cfg.keySecret) {
      throw new Error('RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET must be configured on the server.');
    }
    const res = await fetch(`${this.apiBase}${path}`, {
      method,
      headers: {
        Authorization: this.authHeader(),
        'Content-Type': 'application/json',
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: unknown = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text.slice(0, 300) };
    }
    if (!res.ok) {
      const errObj = json as { error?: { description?: string } };
      throw new Error(`Razorpay API ${method} ${path} failed (${res.status}): ${errObj.error?.description ?? 'unknown error'}`);
    }
    return json as T;
  }

  private mapSubscription(raw: Record<string, unknown>): ProviderSubscriptionSnapshot {
    const notes = (raw.notes ?? {}) as Record<string, unknown>;
    const startSec = Number(raw.current_start);
    const endSec = Number(raw.current_end);
    return {
      subscriptionId: String(raw.id ?? ''),
      planId: typeof notes.plan_id === 'string' ? (notes.plan_id as PlanId) : undefined,
      interval: typeof notes.interval === 'string' ? (notes.interval as BillingInterval) : undefined,
      seats: Math.max(1, Number(raw.quantity ?? 1) || 1),
      status: RAZORPAY_STATUS_MAP[String(raw.status ?? '')] ?? 'pending',
      currentPeriodStart: Number.isFinite(startSec) && startSec > 0 ? new Date(startSec * 1000).toISOString() : undefined,
      currentPeriodEnd: Number.isFinite(endSec) && endSec > 0 ? new Date(endSec * 1000).toISOString() : undefined,
      cancelAtPeriodEnd: Boolean(raw.ended_at || raw.status === 'cancelled'),
      shortUrl: typeof raw.short_url === 'string' ? raw.short_url : undefined,
      updatedAt: new Date().toISOString(),
    };
  }

  async createCheckout(input: CreateCheckoutInput): Promise<CreateCheckoutResult> {
    const rzpPlanId = this.resolvePlanId(input.planId, input.interval, input.currency);
    const created = await this.request<Record<string, unknown>>('POST', '/v1/subscriptions', {
      plan_id: rzpPlanId,
      total_count: input.interval === 'annual' ? 10 : 120,
      quantity: Math.max(1, input.seats),
      customer_notify: true,
      notes: {
        org_id: input.orgId,
        plan_id: input.planId,
        interval: input.interval,
        currency: input.currency,
      },
    });
    const subId = String(created.id);
    const shortUrl = typeof created.short_url === 'string' ? created.short_url : '';
    return {
      provider: 'razorpay',
      mode: 'razorpay_checkout',
      subscriptionId: subId,
      checkoutUrl: shortUrl || input.returnUrl,
      shortUrl: shortUrl || undefined,
      publicKeyId: this.cfg.keyId, // public key ONLY
      currency: input.currency,
      planId: input.planId,
      interval: input.interval,
      seats: Math.max(1, input.seats),
      appliesNote: 'Hosted Razorpay Checkout — card data never touches ReconFlow servers.',
    };
  }

  async createPortalSession(_orgId: string, subscriptionId: string, returnUrl: string): Promise<PortalSessionResult> {
    const snap = await this.fetchSubscription(subscriptionId);
    return {
      provider: 'razorpay',
      url: snap.shortUrl || returnUrl,
      note: 'Razorpay uses authenticated subscription links for payment method updates.',
    };
  }

  async fetchSubscription(subscriptionId: string): Promise<ProviderSubscriptionSnapshot> {
    const raw = await this.request<Record<string, unknown>>('GET', `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`);
    return this.mapSubscription(raw);
  }

  async cancel(subscriptionId: string, options?: { atPeriodEnd?: boolean }): Promise<ProviderSubscriptionSnapshot> {
    const raw = await this.request<Record<string, unknown>>(
      'POST',
      `/v1/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`,
      { cancel_at_cycle_end: options?.atPeriodEnd === false ? 0 : 1 },
    );
    return this.mapSubscription(raw);
  }

  async pause(subscriptionId: string): Promise<ProviderSubscriptionSnapshot> {
    const raw = await this.request<Record<string, unknown>>(
      'POST',
      `/v1/subscriptions/${encodeURIComponent(subscriptionId)}/pause`,
      { pause_at: 'now' },
    );
    return this.mapSubscription(raw);
  }

  async resume(subscriptionId: string): Promise<ProviderSubscriptionSnapshot> {
    const raw = await this.request<Record<string, unknown>>(
      'POST',
      `/v1/subscriptions/${encodeURIComponent(subscriptionId)}/resume`,
      { resume_at: 'now' },
    );
    return this.mapSubscription(raw);
  }

  async changeSeats(
    subscriptionId: string,
    seats: number,
    options?: { scheduleChangeAt?: 'now' | 'cycle_end' },
  ): Promise<{ snapshot: ProviderSubscriptionSnapshot; appliesLabel: 'applies now' | 'applies at renewal' }> {
    const scheduleChangeAt = options?.scheduleChangeAt ?? 'cycle_end';
    const raw = await this.request<Record<string, unknown>>(
      'PATCH',
      `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
      {
        quantity: Math.max(1, Math.floor(seats)),
        schedule_change_at: scheduleChangeAt,
      },
    );
    return {
      snapshot: this.mapSubscription(raw),
      appliesLabel: scheduleChangeAt === 'now' ? 'applies now' : 'applies at renewal',
    };
  }

  parseWebhook(
    rawBody: Buffer | string,
    headers: Record<string, string | string[] | undefined>,
  ): { valid: boolean; reason?: string; events: NormalisedBillingEvent[] } {
    const signature = getHeader(headers, 'x-razorpay-signature');
    if (!verifyRazorpaySignature(rawBody, signature, this.cfg.webhookSecret)) {
      return { valid: false, reason: 'Invalid X-Razorpay-Signature HMAC-SHA256 digest.', events: [] };
    }

    const eventIdHeader = getHeader(headers, 'x-razorpay-event-id');
    const text = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return { valid: false, reason: 'Malformed webhook JSON payload.', events: [] };
    }

    const eventName = String(body.event ?? '');
    const mappedType = RAZORPAY_EVENT_MAP[eventName];
    if (!mappedType) {
      return { valid: true, events: [] };
    }

    const payload = (body.payload ?? {}) as Record<string, { entity?: Record<string, unknown> }>;
    const sub = payload.subscription?.entity;
    const pay = payload.payment?.entity;
    const ref = payload.refund?.entity;
    const notes = ((sub?.notes ?? pay?.notes ?? {}) as Record<string, unknown>);
    const createdAtSec = Number(body.created_at ?? Math.floor(Date.now() / 1000));
    const endSec = Number(sub?.current_end ?? 0);
    const startSec = Number(sub?.current_start ?? 0);

    const eventId =
      eventIdHeader ||
      `rzp-${crypto.createHash('sha256').update(text).digest('hex').slice(0, 24)}`;

    const status = sub?.status ? (RAZORPAY_STATUS_MAP[String(sub.status)] ?? 'pending') : undefined;
    const event: NormalisedBillingEvent = {
      eventId,
      provider: 'razorpay',
      providerEventName: eventName,
      type: mappedType,
      occurredAt: new Date(createdAtSec * 1000).toISOString(),
      orgId: typeof notes.org_id === 'string' ? notes.org_id : undefined,
      subscriptionId: sub?.id ? String(sub.id) : (pay?.subscription_id ? String(pay.subscription_id) : undefined),
      paymentId: pay?.id ? String(pay.id) : undefined,
      refundId: ref?.id ? String(ref.id) : undefined,
      planId: typeof notes.plan_id === 'string' ? (notes.plan_id as PlanId) : undefined,
      interval: typeof notes.interval === 'string' ? (notes.interval as BillingInterval) : undefined,
      seats: sub?.quantity !== undefined ? Math.max(1, Number(sub.quantity)) : undefined,
      currency: pay?.currency === 'INR' || pay?.currency === 'USD'
        ? pay.currency
        : (notes.currency === 'INR' || notes.currency === 'USD' ? notes.currency : undefined),
      amountMinor: pay?.amount !== undefined ? Number(pay.amount) : undefined,
      status,
      currentPeriodStart: startSec > 0 ? new Date(startSec * 1000).toISOString() : undefined,
      currentPeriodEnd: endSec > 0 ? new Date(endSec * 1000).toISOString() : undefined,
      cancelAtPeriodEnd: eventName === 'subscription.cancelled',
      requiresRefetch: eventName.startsWith('subscription.'),
      rawSummary: {
        event: eventName,
        subscriptionStatus: sub?.status ?? null,
        paymentStatus: pay?.status ?? null,
      },
    };
    return { valid: true, events: [event] };
  }

  async listInvoices(_orgId: string, _subscriptionId: string): Promise<ProviderInvoice[]> {
    // Self-managed invoices are generated and served directly from ReconFlow's DB (`invoicing.ts`).
    return [];
  }

  async listSettlements(): Promise<Array<{ settlementId: string; amountMinor: number; currency: CurrencyCode; createdAt: string }>> {
    const res = await this.request<{ items?: Array<Record<string, unknown>> }>('GET', '/v1/settlements');
    return (res.items ?? []).map((item) => ({
      settlementId: String(item.id ?? ''),
      amountMinor: Number(item.amount ?? 0),
      currency: item.currency === 'USD' ? 'USD' : 'INR',
      createdAt: item.created_at ? new Date(Number(item.created_at) * 1000).toISOString() : new Date().toISOString(),
    }));
  }
}
