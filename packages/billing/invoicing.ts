// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Self-Managed Invoicing (Indian Financial Year April–March) & Reconciliation Helpers.
 *
 * DRAFT — NEEDS ACCOUNTANT REVIEW:
 * SAC codes, GST rates, LUT reference, and export-of-services zero-rating rules
 * are intentionally configurable fields supplied by the founder and their CA.
 */

import type { CurrencyCode } from '../entitlements/plans.config';

export interface SellerTaxConfig {
  legalName: string;
  address: string;
  gstin: string;
  sacCode: string;
  domesticGstRatePct: number;
  lutReference: string;
  defaultPurposeCode: string;
}

export interface CustomerBillingProfile {
  name: string;
  address: string;
  country: string; // ISO-2 e.g. IN, US, DE
  taxId?: string;
}

export interface InvoiceTaxLine {
  label: string;
  sacCode: string;
  ratePct: number;
  taxableValueMinor: number;
  taxAmountMinor: number;
}

export interface InvoiceRecord {
  id: string;
  invoiceNumber: string;
  financialYear: string;
  sequenceNumber: number;
  orgId: string;
  subscriptionId: string;
  paymentId: string;
  settlementId?: string | null;
  currency: CurrencyCode;
  subtotalMinor: number;
  taxTotalMinor: number;
  totalMinor: number;
  isExportZeroRated: boolean;
  purposeCode?: string | null;
  seller: SellerTaxConfig;
  customer: CustomerBillingProfile;
  lineItems: Array<{ description: string; quantity: number; unitPriceMinor: number; amountMinor: number }>;
  taxLines: InvoiceTaxLine[];
  status: 'paid' | 'refunded';
  issuedAt: string;
  accountantNotice: string;
}

export interface SettlementReconciliationRow {
  paymentId: string;
  invoiceNumber: string | null;
  settlementId: string | null;
  currency: CurrencyCode;
  expectedMinor: number;
  settledMinor: number | null;
  matched: boolean;
  mismatchReason: string | null;
  purposeCode: string | null;
}

/**
 * Returns the Indian Financial Year label (April 1 – March 31), e.g.:
 *   2026-03-31 -> "2025-26"
 *   2026-04-01 -> "2026-27"
 */
export function getIndianFinancialYear(date: Date): string {
  const year = date.getUTCFullYear();
  const monthZeroIdx = date.getUTCMonth(); // 0=Jan, 3=Apr
  const startYear = monthZeroIdx >= 3 ? year : year - 1;
  const endTwoDigit = String((startYear + 1) % 100).padStart(2, '0');
  return `${startYear}-${endTwoDigit}`;
}

export function formatInvoiceNumber(financialYear: string, sequence: number, prefix = 'RF'): string {
  return `${prefix}/${financialYear}/${String(sequence).padStart(5, '0')}`;
}

export function buildInvoiceRecord(params: {
  id: string;
  sequenceNumber: number;
  orgId: string;
  subscriptionId: string;
  paymentId: string;
  currency: CurrencyCode;
  subtotalMinor: number;
  description: string;
  quantity: number;
  seller: SellerTaxConfig;
  customer: CustomerBillingProfile;
  issuedAt: Date;
  settlementId?: string | null;
  status?: 'paid' | 'refunded';
}): InvoiceRecord {
  const fy = getIndianFinancialYear(params.issuedAt);
  const invoiceNumber = formatInvoiceNumber(fy, params.sequenceNumber);
  const isExport = params.customer.country.trim().toUpperCase() !== 'IN';
  const ratePct = isExport ? 0 : Math.max(0, params.seller.domesticGstRatePct);
  const taxAmountMinor = Math.round((params.subtotalMinor * ratePct) / 100);
  const unitPriceMinor = Math.round(params.subtotalMinor / Math.max(1, params.quantity));

  const taxLines: InvoiceTaxLine[] = isExport
    ? [
        {
          label: params.seller.lutReference
            ? `Export of services — zero-rated under LUT ${params.seller.lutReference} (needs accountant review)`
            : 'Export of services — zero-rated (configure LUT reference with accountant)',
          sacCode: params.seller.sacCode,
          ratePct: 0,
          taxableValueMinor: params.subtotalMinor,
          taxAmountMinor: 0,
        },
      ]
    : [
        {
          label: `GST (${ratePct}% configurable — needs accountant review)`,
          sacCode: params.seller.sacCode,
          ratePct,
          taxableValueMinor: params.subtotalMinor,
          taxAmountMinor,
        },
      ];

  return {
    id: params.id,
    invoiceNumber,
    financialYear: fy,
    sequenceNumber: params.sequenceNumber,
    orgId: params.orgId,
    subscriptionId: params.subscriptionId,
    paymentId: params.paymentId,
    settlementId: params.settlementId ?? null,
    currency: params.currency,
    subtotalMinor: params.subtotalMinor,
    taxTotalMinor: taxAmountMinor,
    totalMinor: params.subtotalMinor + taxAmountMinor,
    isExportZeroRated: isExport,
    purposeCode: isExport ? (params.seller.defaultPurposeCode || null) : null,
    seller: params.seller,
    customer: params.customer,
    lineItems: [
      {
        description: params.description,
        quantity: params.quantity,
        unitPriceMinor,
        amountMinor: params.subtotalMinor,
      },
    ],
    taxLines,
    status: params.status ?? 'paid',
    issuedAt: params.issuedAt.toISOString(),
    accountantNotice: 'DRAFT invoice template — needs accountant review (SAC/GST/LUT/export rules are configurable).',
  };
}

export function reconcileSettlements(
  invoices: InvoiceRecord[],
  settlements: Array<{ paymentId: string; settlementId: string; amountMinor: number; currency: CurrencyCode }>,
): SettlementReconciliationRow[] {
  const byPayment = new Map(settlements.map((s) => [s.paymentId, s]));
  const rows: SettlementReconciliationRow[] = [];

  for (const inv of invoices) {
    const s = byPayment.get(inv.paymentId);
    if (!s) {
      rows.push({
        paymentId: inv.paymentId,
        invoiceNumber: inv.invoiceNumber,
        settlementId: inv.settlementId ?? null,
        currency: inv.currency,
        expectedMinor: inv.totalMinor,
        settledMinor: null,
        matched: false,
        mismatchReason: 'Missing settlement entry',
        purposeCode: inv.purposeCode ?? null,
      });
      continue;
    }
    const matched = s.amountMinor === inv.totalMinor && s.currency === inv.currency;
    rows.push({
      paymentId: inv.paymentId,
      invoiceNumber: inv.invoiceNumber,
      settlementId: s.settlementId,
      currency: inv.currency,
      expectedMinor: inv.totalMinor,
      settledMinor: s.amountMinor,
      matched,
      mismatchReason: matched
        ? null
        : s.currency !== inv.currency
          ? `Currency mismatch (${inv.currency} vs ${s.currency})`
          : `Amount delta (${inv.totalMinor} vs ${s.amountMinor})`,
      purposeCode: inv.purposeCode ?? null,
    });
  }

  for (const s of settlements) {
    if (!invoices.some((i) => i.paymentId === s.paymentId)) {
      rows.push({
        paymentId: s.paymentId,
        invoiceNumber: null,
        settlementId: s.settlementId,
        currency: s.currency,
        expectedMinor: 0,
        settledMinor: s.amountMinor,
        matched: false,
        mismatchReason: 'Settlement has no matching invoice',
        purposeCode: null,
      });
    }
  }
  return rows;
}

function escapeCsvCell(value: unknown): string {
  const s = String(value ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportInvoicesCsv(invoices: InvoiceRecord[]): string {
  const header = [
    'invoice_number',
    'financial_year',
    'issued_at',
    'status',
    'org_id',
    'customer_name',
    'customer_country',
    'customer_tax_id',
    'currency',
    'subtotal_minor',
    'tax_total_minor',
    'total_minor',
    'export_zero_rated',
    'purpose_code',
    'payment_id',
    'settlement_id',
  ];
  const lines = [header.join(',')];
  for (const inv of invoices) {
    lines.push(
      [
        inv.invoiceNumber,
        inv.financialYear,
        inv.issuedAt,
        inv.status,
        inv.orgId,
        inv.customer.name,
        inv.customer.country,
        inv.customer.taxId ?? '',
        inv.currency,
        inv.subtotalMinor,
        inv.taxTotalMinor,
        inv.totalMinor,
        inv.isExportZeroRated ? 'true' : 'false',
        inv.purposeCode ?? '',
        inv.paymentId,
        inv.settlementId ?? '',
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }
  return lines.join('\n') + '\n';
}

export function escapeHtml(input: string): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderPrintableInvoiceHtml(inv: InvoiceRecord): string {
  const fmt = (minor: number) => `${inv.currency} ${(minor / 100).toFixed(2)}`;
  const rows = inv.lineItems
    .map(
      (l) =>
        `<tr><td>${escapeHtml(l.description)}</td><td>${l.quantity}</td><td>${escapeHtml(fmt(l.unitPriceMinor))}</td><td>${escapeHtml(fmt(l.amountMinor))}</td></tr>`,
    )
    .join('');
  const taxes = inv.taxLines
    .map(
      (t) =>
        `<tr><td>${escapeHtml(t.label)} (SAC ${escapeHtml(t.sacCode)})</td><td>${t.ratePct}%</td><td>${escapeHtml(fmt(t.taxableValueMinor))}</td><td>${escapeHtml(fmt(t.taxAmountMinor))}</td></tr>`,
    )
    .join('');

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Invoice ${escapeHtml(inv.invoiceNumber)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:760px;margin:2rem auto;color:#111;padding:0 1rem}table{width:100%;border-collapse:collapse;margin:1rem 0}th,td{border:1px solid #ddd;padding:8px;text-align:left;font-size:13px}.note{background:#fff8e1;border:1px solid #f5d061;padding:10px;font-size:12px}</style></head>
<body><h1>Invoice ${escapeHtml(inv.invoiceNumber)}</h1>
<div class="note">${escapeHtml(inv.accountantNotice)}</div>
<p><strong>Issued:</strong> ${escapeHtml(inv.issuedAt.slice(0, 10))} | <strong>FY:</strong> ${escapeHtml(inv.financialYear)} | <strong>Payment ID:</strong> ${escapeHtml(inv.paymentId)}</p>
<p><strong>Seller:</strong> ${escapeHtml(inv.seller.legalName)} — ${escapeHtml(inv.seller.address)} — GSTIN: ${escapeHtml(inv.seller.gstin || 'Configure in settings')}</p>
<p><strong>Bill To:</strong> ${escapeHtml(inv.customer.name)} — ${escapeHtml(inv.customer.address)} (${escapeHtml(inv.customer.country)}) — Tax ID: ${escapeHtml(inv.customer.taxId || 'N/A')}</p>
<table><thead><tr><th>Description</th><th>Qty</th><th>Unit</th><th>Amount</th></tr></thead><tbody>${rows}</tbody></table>
<table><thead><tr><th>Tax</th><th>Rate</th><th>Taxable Value</th><th>Tax Amount</th></tr></thead><tbody>${taxes}</tbody></table>
<p><strong>Total:</strong> ${escapeHtml(fmt(inv.totalMinor))}</p></body></html>`;
}
