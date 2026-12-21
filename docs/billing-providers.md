# Billing Providers & India Compliance Checklist (DRAFT — needs legal review & accountant review)

> **DRAFT: Needs legal review and Indian chartered accountant (CA) review before accepting live payments.** ReconFlow uses a provider-neutral billing layer (`BILLING_PROVIDER`).

## Adapter Verification Status

| Provider | Role | Status | Signature Header & Spec |
|---|---|---|---|
| `razorpay` | Primary gateway (India + international) | Implemented from official Razorpay API/Webhook docs (test with live/test keys before launch) | `X-Razorpay-Signature` HMAC-SHA256 over raw body; `x-razorpay-event-id` for idempotency |
| `mock` | Local testing & demos | Verified end-to-end with unit tests | Simulated HMAC signature |
| `paddle` | Skeleton (MoR alternative) | **Untested skeleton** (verified header spec: `Paddle-Signature: ts=...;h1=...` over `{ts}:{raw_body}`) | Official docs: developer.paddle.com |
| `lemonsqueezy` | Skeleton (MoR alternative) | **Untested skeleton** (verified header spec: `X-Signature` HMAC-SHA256 hex over raw body) | Official docs: docs.lemonsqueezy.com |
| `dodopayments` | Skeleton (MoR alternative) | **Untested skeleton** (verified spec: Standard Webhooks `webhook-id`, `webhook-signature`, `webhook-timestamp`) | Official docs: docs.dodopayments.com |
| `stripe` | Skeleton | **Untested skeleton** (verified header spec: `Stripe-Signature: t=...,v1=...` over `{t}.{raw_body}`) | Official docs: stripe.com/docs/webhooks |

## Razorpay Subscription & Seats Design
Razorpay Subscriptions supports `quantity` directly on `POST /v1/subscriptions` and `PATCH /v1/subscriptions/{id}` (`schedule_change_at: "now" | "cycle_end"`). ReconFlow uses `quantity` for seat-based Team plans, so you only need one Razorpay Plan ID per `(plan, interval, currency)` in `BILLING_PRODUCT_IDS`.

## Tax Modes (`TAX_MODE`)
- **`self_managed` (default for Razorpay / Stripe):** ReconFlow's legal entity is the seller. ReconFlow stores customer country, billing address, and optional tax ID/GSTIN, and generates sequential invoices per **Indian financial year (April 1 – March 31)** (e.g. `RF/2026-27/00001`). **SAC code, GST rates, LUT reference, and export-of-services zero-rating rules are configurable fields** — do NOT hard-code tax advice; confirm with your CA.
- **`merchant_of_record` (Paddle / Lemon Squeezy / Dodo):** The provider acts as reseller and issues tax invoices directly.

## Pre-Launch Checklist (Founder in India)
1. **Written category approval:** Confirm in writing with Razorpay (or any chosen provider) that an **authorized reconnaissance / cybersecurity SaaS tool** is an approved product category and will not trigger sudden account holds.
2. **KYC & International Payments:** Complete business KYC and enable international card/USD acceptance (check current Razorpay limits and rolling reserves).
3. **Mandatory policy pages published before review:** Terms of Service, Privacy Policy (`PRIVACY.md`), Refund & Cancellation Policy, Acceptable Use Policy (`ACCEPTABLE_USE.md`), and Contact/Address page.
4. **Settlement timing & fees:** Record domestic vs international settlement cycles (T+N), FX markup, MDR, and GST charged on gateway fees.
5. **Refund & chargeback policy:** Define response SLAs, evidence retention (authorization logs, invoice, IP, timestamps), and dispute notifications.
6. **Foreign inflow / export paperwork (ask your CA & bank):** Confirm required **purpose code** (e.g., IT/software services), e-FIRC / FIRS / BRC collection from Razorpay and your bank, LUT filing for zero-rated exports of services, and monthly reconciliation CSV export (`Settings > Billing` / Admin Console).
7. **Key separation:** Keep **test-mode** (`rzp_test_...`) and **live-mode** (`rzp_live_...`) keys strictly separated across environments. Never commit keys to git or expose secret keys in browser bundles.
