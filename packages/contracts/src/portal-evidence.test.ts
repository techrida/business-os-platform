// C28: the evidence a customer sends with a portal acceptance or after it, the scan state of an upload, and the
// three optional keys of the customer's quotation view.
// Run with: pnpm --filter @bos/contracts exec vitest run src/portal-evidence.test.ts
import { describe, expect, it } from 'vitest';

import {
  AcceptQuotationBodySchema,
  CustomerQuotationViewSchema,
  PortalAddEvidenceBodySchema,
} from './index.js';

const A = '0f8fad5b-d9cb-469f-a165-70867728950e';
const B = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const C = 'a3bb189e-8bf9-4888-9912-ace4e6543002';
const D = 'e2c7d4a1-5b6f-4c3d-8e9f-0a1b2c3d4e5f';
const E = 'b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e';
const F = 'c9d8e7f6-a5b4-4c3d-9e2f-1a0b9c8d7e6f';

const signed = { acceptedByName: 'Ram', confirm: true } as const;
const po = { kind: 'purchase_order', documentIds: [A], reference: 'PO-77', date: '2026-12-01' };

/** The smallest valid customer view (as portal.test.ts builds it). */
const view = () => ({
  id: A,
  number: 'QT-2082-0042',
  revisionNo: 2,
  status: 'sent',
  issueDate: '2026-11-08',
  validUntil: '2026-11-23',
  currency: 'USD',
  issuer: {
    legalName: 'Techrida Pvt. Ltd.',
    panVatNo: '301234567',
    country: 'NP',
    address: { line: '1 Durbar Marg', city: 'Kathmandu' },
  },
  customer: {
    legalName: 'Himal Traders Pvt. Ltd.',
    panVatNo: null,
    country: 'US',
    address: { line: '1 Durbar Marg', city: 'Kathmandu' },
  },
  contact: { fullName: 'Sita Rai', email: 'sita@himal.example' },
  scope: 'Supply and install 12 panels',
  assumptions: null,
  exclusions: null,
  termsAndConditions: null,
  deliveryTimeline: '6 weeks',
  paymentTermName: 'Net 30',
  paymentSchedule: [{ label: 'Advance', percent: '60', amount: '366120.00' }],
  lines: [
    {
      lineNo: 1,
      description: 'Solar panel 550W',
      uom: 'pcs',
      quantity: '12',
      unitPrice: '45000.00',
      amount: '540000.00',
    },
  ],
  totals: {
    subtotal: '540000.00',
    discountAmount: '0.00',
    taxableAmount: '540000.00',
    taxAmount: '70200.00',
    total: '610200.00',
  },
  taxSummary: [{ label: 'VAT', percent: '13', base: '540000.00', tax: '70200.00' }],
  display: {
    numberSystems: { NPR: 'south_asian', INR: 'south_asian', USD: 'international' },
    dateFormat: 'dd MMM yyyy',
  },
  file: null,
});

describe('portal evidence (C28)', () => {
  it('accepts with no evidence and with a purchase order', () => {
    expect(AcceptQuotationBodySchema.parse(signed).evidence).toEqual([]);
    const parsed = AcceptQuotationBodySchema.parse({ ...signed, evidence: [po] });
    expect(parsed.evidence).toEqual([po]);
  });

  it('refuses a kind twice, a file twice, six files, four kinds, a long number, a bad date and an extra key', () => {
    const refused = [
      [po, { kind: 'purchase_order', documentIds: [B] }],
      [po, { kind: 'contract', documentIds: [A] }],
      [{ kind: 'purchase_order', documentIds: [A, B, C, D, E, F] }],
      [
        { kind: 'purchase_order', documentIds: [A] },
        { kind: 'contract', documentIds: [B] },
        { kind: 'signed_quote', documentIds: [C] },
        { kind: 'purchase_order', documentIds: [D] },
      ],
      [{ kind: 'purchase_order', documentIds: [A], reference: 'P'.repeat(81) }],
      [{ kind: 'purchase_order', documentIds: [A], date: '2026-13-01' }],
      [{ ...po, note: 'extra' }],
    ];
    for (const evidence of refused) {
      expect(AcceptQuotationBodySchema.safeParse({ ...signed, evidence }).success).toBe(false);
    }
  });

  it('needs at least one document to add after acceptance', () => {
    expect(PortalAddEvidenceBodySchema.safeParse({ evidence: [] }).success).toBe(false);
    expect(PortalAddEvidenceBodySchema.safeParse({ evidence: [po] }).success).toBe(true);
  });

  it('parses a view with and without the new keys', () => {
    expect(CustomerQuotationViewSchema.safeParse(view()).success).toBe(true);
    const uploaded = { kind: 'purchase_order', reference: null, confirmed: false };
    expect(
      CustomerQuotationViewSchema.safeParse({
        ...view(),
        evidenceNeeded: ['purchase_order'],
        evidenceUploaded: [uploaded],
        contractToSign: null,
      }).success,
    ).toBe(true);
    expect(
      CustomerQuotationViewSchema.safeParse({
        ...view(),
        evidenceUploaded: [{ ...uploaded, documentId: A }],
      }).success,
    ).toBe(false);
  });
});
