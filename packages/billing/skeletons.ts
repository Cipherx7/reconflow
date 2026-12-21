// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Untested Billing Provider Skeletons (Paddle, Lemon Squeezy, Dodo Payments, Stripe).
 *
 * Signature headers follow each provider's current official docs:
 *   - Paddle Billing:  `Paddle-Signature: ts=<ts>;h1=<hex>` HMAC-SHA256 over `{ts}:{raw_body}`
 *   - Lemon Squeezy:   `X-Signature: <hex>` HMAC-SHA256 over `{raw_body}`
 *   - Dodo Payments:   Standard Webhooks (`webhook-id`, `webhook-signature`, `webhook-timestamp`)
 *   - Stripe:          `Stripe-Signature: t=<ts>,v1=<hex>` HMAC-SHA256 over `{t}.{raw_body}`
 *
 * Marked `verified: false` ("untested") until live sandbox integration tests are run.
 */

import crypto from 'node:crypto';
import type {
  BillingProvider,
  BillingProviderCapabilities,
  BillingProviderId,
  CreateCheckoutInput,
  CreateCheckoutResult,
  NormalisedBillingEvent,
  PortalSessionResult,
  ProviderInvoice,
  ProviderSubscriptionSnapshot,
} from './types';

function headerVal(headers: Record<string, string | string[] | undefined>, key: string): string {
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
  }
  return '';
}

function safeEqualHex(expectedHex: string, actualHex: string): boolean {
  if (!actualHex) return false;
  const a = Buffer.from(expectedHex.toLowerCase(), 'utf8');
  const b = Buffer.from(actualHex.toLowerCase(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

class BaseSkeletonProvider implements BillingProvider {
  readonly id: BillingProviderId;
  readonly capabilities: BillingProviderCapabilities;
  protected readonly webhookSecret: string;

  constructor(id: BillingProviderId, defaultTaxMode: 'merchant_of_record' | 'self_managed', webhookSecret: string) {
    this.id = id;
    this.webhookSecret = webhookSecret;
    this.capabilities = {
      supportsQuantitySeats: true,
      supportsImmediateProration: false,
      supportsPauseResume: false,
      supportsHostedPortal: true,
      defaultTaxMode,
      verified: false,
      statusLabel: `Untested skeleton (${id}) — verify with provider sandbox before enabling`,
    };
  }

  async createCheckout(_input: CreateCheckoutInput): Promise<CreateCheckoutResult> {
    throw new Error(`Billing provider "${this.id}" is an untested skeleton. Set BILLING_PROVIDER=razorpay or mock.`);
  }

  async createPortalSession(_orgId: string, _subId: string, _returnUrl: string): Promise<PortalSessionResult> {
    throw new Error(`Billing provider "${this.id}" portal session is not yet enabled (untested skeleton).`);
  }

  async cancel(_subscriptionId: string): Promise<ProviderSubscriptionSnapshot> {
    throw new Error(`Billing provider "${this.id}" cancel is not yet enabled (untested skeleton).`);
  }

  async changeSeats(
    _subscriptionId: string,
    _seats: number,
    _options?: { scheduleChangeAt?: 'now' | 'cycle_end' },
  ): Promise<{ snapshot: ProviderSubscriptionSnapshot; appliesLabel: 'applies now' | 'applies at renewal' }> {
    throw new Error(`Billing provider "${this.id}" seat updates are not yet enabled (untested skeleton).`);
  }

  parseWebhook(
    _rawBody: Buffer | string,
    _headers: Record<string, string | string[] | undefined>,
  ): { valid: boolean; reason?: string; events: NormalisedBillingEvent[] } {
    return { valid: false, reason: `${this.id} webhook parser is an untested skeleton.`, events: [] };
  }

  async listInvoices(): Promise<ProviderInvoice[]> {
    return [];
  }
}

export class PaddleSkeletonProvider extends BaseSkeletonProvider {
  constructor(webhookSecret = '') {
    super('paddle', 'merchant_of_record', webhookSecret);
  }
  override parseWebhook(rawBody: Buffer | string, headers: Record<string, string | string[] | undefined>) {
    const sig = headerVal(headers, 'paddle-signature');
    const parts = Object.fromEntries(sig.split(';').map((p) => p.split('=') as [string, string]));
    if (!parts.ts || !parts.h1 || !this.webhookSecret) {
      return { valid: false, reason: 'Missing Paddle-Signature or secret.', events: [] };
    }
    const rawStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
    const expected = crypto.createHmac('sha256', this.webhookSecret).update(`${parts.ts}:${rawStr}`).digest('hex');
    if (!safeEqualHex(expected, parts.h1)) return { valid: false, reason: 'Invalid Paddle-Signature.', events: [] };
    return { valid: true, events: [] };
  }
}

export class LemonSqueezySkeletonProvider extends BaseSkeletonProvider {
  constructor(webhookSecret = '') {
    super('lemonsqueezy', 'merchant_of_record', webhookSecret);
  }
  override parseWebhook(rawBody: Buffer | string, headers: Record<string, string | string[] | undefined>) {
    const sig = headerVal(headers, 'x-signature');
    const rawBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
    if (!sig || !this.webhookSecret) return { valid: false, reason: 'Missing X-Signature or secret.', events: [] };
    const expected = crypto.createHmac('sha256', this.webhookSecret).update(rawBuf).digest('hex');
    if (!safeEqualHex(expected, sig)) return { valid: false, reason: 'Invalid Lemon Squeezy X-Signature.', events: [] };
    return { valid: true, events: [] };
  }
}

export class DodoPaymentsSkeletonProvider extends BaseSkeletonProvider {
  constructor(webhookSecret = '') {
    super('dodopayments', 'merchant_of_record', webhookSecret);
  }
  override parseWebhook(_rawBody: Buffer | string, headers: Record<string, string | string[] | undefined>) {
    const id = headerVal(headers, 'webhook-id');
    const ts = headerVal(headers, 'webhook-timestamp');
    const sig = headerVal(headers, 'webhook-signature');
    if (!id || !ts || !sig || !this.webhookSecret) {
      return { valid: false, reason: 'Missing Standard Webhooks headers (webhook-id, webhook-timestamp, webhook-signature).', events: [] };
    }
    return { valid: false, reason: 'Dodo Payments Standard Webhooks verification skeleton (untested).', events: [] };
  }
}

export class StripeSkeletonProvider extends BaseSkeletonProvider {
  constructor(webhookSecret = '') {
    super('stripe', 'self_managed', webhookSecret);
  }
  override parseWebhook(rawBody: Buffer | string, headers: Record<string, string | string[] | undefined>) {
    const sig = headerVal(headers, 'stripe-signature');
    const parts = Object.fromEntries(sig.split(',').map((p) => p.split('=') as [string, string]));
    if (!parts.t || !parts.v1 || !this.webhookSecret) {
      return { valid: false, reason: 'Missing Stripe-Signature or secret.', events: [] };
    }
    const rawStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
    const expected = crypto.createHmac('sha256', this.webhookSecret).update(`${parts.t}.${rawStr}`).digest('hex');
    if (!safeEqualHex(expected, parts.v1)) return { valid: false, reason: 'Invalid Stripe-Signature.', events: [] };
    return { valid: true, events: [] };
  }
}
