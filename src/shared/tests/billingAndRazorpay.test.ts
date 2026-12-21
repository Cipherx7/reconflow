// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  MockBillingProvider,
  RazorpayBillingProvider,
  buildInvoiceRecord,
  exportInvoicesCsv,
  getIndianFinancialYear,
  reconcileSettlements,
  renderPrintableInvoiceHtml,
  verifyRazorpaySignature,
  type SellerTaxConfig,
} from '../../../packages/billing/index';

const SELLER: SellerTaxConfig = {
  legalName: 'ReconFlow Security Tools',
  address: 'Bengaluru, KA, India',
  gstin: '29AAAAA0000A1Z5',
  sacCode: '998314',
  domesticGstRatePct: 18,
  lutReference: 'AD290426000001',
  defaultPurposeCode: 'P0802',
};

test('Mock billing adapter: checkout, signed webhook, seat change, pause/resume, cancel', async () => {
  const mock = new MockBillingProvider('test-secret-123');
  const checkout = await mock.createCheckout({
    orgId: 'org_1',
    planId: 'team',
    interval: 'monthly',
    currency: 'INR',
    seats: 3,
    customerEmail: 'ops@example.com',
    returnUrl: 'http://localhost:3000/#settings',
  });
  assert.equal(checkout.provider, 'mock');
  assert.ok(checkout.subscriptionId.startsWith('sub_mock_'));

  const payload = JSON.stringify({
    eventId: 'evt_mock_001',
    type: 'subscription.created',
    orgId: 'org_1',
    subscriptionId: checkout.subscriptionId,
    planId: 'team',
    interval: 'monthly',
    seats: 3,
    currency: 'INR',
    amountMinor: 100000,
  });
  const sig = mock.signMockBody(payload);
  const parsedOk = mock.parseWebhook(payload, { 'x-mock-signature': sig });
  assert.equal(parsedOk.valid, true);
  assert.equal(parsedOk.events.length, 1);
  assert.equal(parsedOk.events[0]!.eventId, 'evt_mock_001');

  const parsedBad = mock.parseWebhook(payload, { 'x-mock-signature': 'deadbeef' });
  assert.equal(parsedBad.valid, false);

  const seatRes = await mock.changeSeats(checkout.subscriptionId, 6, { scheduleChangeAt: 'cycle_end' });
  assert.equal(seatRes.snapshot.seats, 6);
  assert.equal(seatRes.appliesLabel, 'applies at renewal');

  const paused = await mock.pause(checkout.subscriptionId);
  assert.equal(paused.status, 'paused');
  const resumed = await mock.resume(checkout.subscriptionId);
  assert.equal(resumed.status, 'active');
  const canceled = await mock.cancel(checkout.subscriptionId, { atPeriodEnd: true });
  assert.equal(canceled.cancelAtPeriodEnd, true);
});

test('Razorpay adapter: verifies X-Razorpay-Signature HMAC-SHA256 over exact raw body and rejects tampering', () => {
  const secret = 'rzp_whsec_test_999';
  const rzp = new RazorpayBillingProvider({
    keyId: 'rzp_test_key',
    keySecret: 'rzp_test_secret',
    webhookSecret: secret,
    productIds: { 'team:monthly:INR': 'plan_team_inr' },
  });

  const rawBody = JSON.stringify({
    event: 'subscription.charged',
    created_at: 1780000000,
    payload: {
      subscription: {
        entity: {
          id: 'sub_RzpTest01',
          status: 'active',
          quantity: 4,
          current_start: 1780000000,
          current_end: 1782592000,
          notes: { org_id: 'org_rzp', plan_id: 'team', interval: 'monthly', currency: 'INR' },
        },
      },
      payment: {
        entity: {
          id: 'pay_RzpTest01',
          amount: 499900,
          currency: 'INR',
          status: 'captured',
        },
      },
    },
  });

  const validSig = crypto.createHmac('sha256', secret).update(Buffer.from(rawBody, 'utf8')).digest('hex');
  assert.equal(verifyRazorpaySignature(rawBody, validSig, secret), true);
  assert.equal(verifyRazorpaySignature(rawBody + ' ', validSig, secret), false);
  assert.equal(verifyRazorpaySignature(rawBody, '00'.repeat(32), secret), false);

  const parsed = rzp.parseWebhook(rawBody, {
    'X-Razorpay-Signature': validSig,
    'x-razorpay-event-id': 'evt_rzp_12345',
  });
  assert.equal(parsed.valid, true);
  assert.equal(parsed.events.length, 1);
  const evt = parsed.events[0]!;
  assert.equal(evt.eventId, 'evt_rzp_12345');
  assert.equal(evt.type, 'payment.succeeded');
  assert.equal(evt.seats, 4);
  assert.equal(evt.amountMinor, 499900);
  assert.equal(evt.requiresRefetch, true);

  // Tampered body with old signature fails
  const bad = rzp.parseWebhook(rawBody.replace('499900', '100'), {
    'X-Razorpay-Signature': validSig,
    'x-razorpay-event-id': 'evt_rzp_12345',
  });
  assert.equal(bad.valid, false);
  assert.equal(bad.events.length, 0);
});

test('Razorpay adapter: maps halted and pending subscription events for grace/retry handling', () => {
  const secret = 'rzp_whsec_test_999';
  const rzp = new RazorpayBillingProvider({
    keyId: 'rzp_test_key',
    keySecret: 'rzp_test_secret',
    webhookSecret: secret,
    productIds: {},
  });
  const body = JSON.stringify({
    event: 'subscription.halted',
    created_at: 1780000100,
    payload: {
      subscription: { entity: { id: 'sub_RzpHalt', status: 'halted', quantity: 2, notes: { org_id: 'org_1' } } },
    },
  });
  const sig = crypto.createHmac('sha256', secret).update(body).digest('hex');
  const out = rzp.parseWebhook(body, { 'x-razorpay-signature': sig, 'x-razorpay-event-id': 'evt_halt_1' });
  assert.equal(out.valid, true);
  assert.equal(out.events[0]!.type, 'subscription.past_due');
  assert.equal(out.events[0]!.status, 'halted');
  assert.equal(out.events[0]!.requiresRefetch, true);
});

test('Indian FY invoice numbering crosses 2026-03-31 -> 2026-04-01 properly', () => {
  assert.equal(getIndianFinancialYear(new Date('2026-03-31T23:59:59.000Z')), '2025-26');
  assert.equal(getIndianFinancialYear(new Date('2026-04-01T00:00:00.000Z')), '2026-27');

  const domestic = buildInvoiceRecord({
    id: 'inv_1',
    sequenceNumber: 1,
    orgId: 'org_in',
    subscriptionId: 'sub_1',
    paymentId: 'pay_1',
    currency: 'INR',
    subtotalMinor: 100000,
    description: 'ReconFlow Team (Monthly)',
    quantity: 2,
    seller: SELLER,
    customer: { name: 'India Sec Corp', address: 'Mumbai', country: 'IN', taxId: '27BBBBB1111B1Z2' },
    issuedAt: new Date('2026-03-31T10:00:00.000Z'),
  });
  assert.equal(domestic.invoiceNumber, 'RF/2025-26/00001');
  assert.equal(domestic.isExportZeroRated, false);
  assert.equal(domestic.taxTotalMinor, 18000);
  assert.equal(domestic.totalMinor, 118000);

  const exportInv = buildInvoiceRecord({
    id: 'inv_2',
    sequenceNumber: 1,
    orgId: 'org_us',
    subscriptionId: 'sub_2',
    paymentId: 'pay_2',
    currency: 'USD',
    subtotalMinor: 10000,
    description: 'ReconFlow Team (Monthly)',
    quantity: 2,
    seller: SELLER,
    customer: { name: 'US <script>alert(1)</script> Corp', address: 'Austin', country: 'US' },
    issuedAt: new Date('2026-04-01T10:00:00.000Z'),
  });
  assert.equal(exportInv.invoiceNumber, 'RF/2026-27/00001');
  assert.equal(exportInv.isExportZeroRated, true);
  assert.equal(exportInv.taxTotalMinor, 0);
  assert.equal(exportInv.purposeCode, 'P0802');

  // HTML escaping prevents XSS in printable invoice
  const html = renderPrintableInvoiceHtml(exportInv);
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));

  // Reconciliation flags mismatch & missing entries
  const rec = reconcileSettlements(
    [domestic, exportInv],
    [
      { paymentId: 'pay_1', settlementId: 'setl_1', amountMinor: 117000, currency: 'INR' }, // 1000 delta
      { paymentId: 'pay_orphan', settlementId: 'setl_2', amountMinor: 5000, currency: 'INR' },
    ],
  );
  const byPay = new Map(rec.map((r) => [r.paymentId, r]));
  assert.equal(byPay.get('pay_1')?.matched, false);
  assert.match(byPay.get('pay_1')?.mismatchReason ?? '', /Amount delta/);
  assert.equal(byPay.get('pay_2')?.matched, false);
  assert.match(byPay.get('pay_2')?.mismatchReason ?? '', /Missing settlement/);
  assert.equal(byPay.get('pay_orphan')?.matched, false);

  const csv = exportInvoicesCsv([domestic, exportInv]);
  assert.ok(csv.includes('RF/2025-26/00001'));
  assert.ok(csv.includes('RF/2026-27/00001'));
});
