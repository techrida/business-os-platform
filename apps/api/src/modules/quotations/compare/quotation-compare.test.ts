// Unit tests of the quotation revision comparison mapper (C33). Pure: two version DTOs in, what differs out.
// Fixtures are full DTOs parsed through the real contract so a drifting shape fails here.
import { QuotationVersionDtoSchema, type QuotationVersionDto } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { withoutCostFigures } from '../drafting/cost-visibility';
import { compareVersions } from './quotation-compare';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const line = (lineNo: number, unitCost: string | null) => ({
  lineNo,
  kind: null,
  hsCode: null,
  hsDescription: null,
  catalogItemId: null,
  description: `Line ${lineNo}`,
  uom: 'lot',
  quantity: '1.0000',
  unitPrice: '100.00',
  unitCost,
  taxCodeId: id(30),
  gross: '100.00',
  discountAlloc: '0.00',
  taxable: '100.00',
});

/** A full version DTO as toQuotationVersionDto builds it: the cost figures present unless a test strips them. */
function version(over: Record<string, unknown> = {}): QuotationVersionDto {
  return QuotationVersionDtoSchema.parse({
    id: id(11),
    quotationId: id(10),
    number: 'QT-2082/83-00042',
    revisionNo: 1,
    status: 'draft',
    rejectionSource: null,
    customerId: id(20),
    contactId: null,
    templateId: null,
    currency: 'NPR',
    issueDate: '2026-11-09',
    validUntil: '2026-11-30',
    scope: null,
    assumptions: null,
    exclusions: null,
    termsAndConditions: null,
    nonStandardTerms: false,
    nonStandardTermsNote: null,
    termsDeviation: null,
    deliveryTimeline: null,
    paymentTermId: null,
    paymentSchedule: [{ label: 'Full payment', percent: '100.0000', amount: '113.00' }],
    discount: null,
    lines: [line(1, '50.00'), line(2, '50.00')],
    taxSummary: [
      { taxCodeId: id(30), label: 'VAT 13%', rate: '13', base: '100.00', tax: '13.00' },
    ],
    totals: {
      subtotal: '100.00',
      discountAmount: '0.00',
      taxableAmount: '100.00',
      taxAmount: '13.00',
      total: '113.00',
      effectiveDiscountPct: '0.0000',
    },
    internalCostTotal: '100.00',
    marginPct: '11.5044',
    nprSnapshot: null,
    approvalRequestId: null,
    snapshotSha256: null,
    renderedDocumentId: null,
    renderedSha256: null,
    renderedScanStatus: null,
    renderFailed: false,
    supersedesVersionId: null,
    supersededByVersionId: null,
    revisionReason: null,
    cancelReason: null,
    submittedAt: null,
    approvedAt: null,
    sentAt: null,
    acceptedAt: null,
    rejectedAt: null,
    expiredAt: null,
    cancelledAt: null,
    version: 1,
    createdAt: '2026-11-01T08:00:00.000Z',
    updatedAt: '2026-11-01T08:00:00.000Z',
    ...over,
  });
}

const fieldOf = (lineFields: readonly { key: string }[], key: string) =>
  lineFields.find((f) => f.key === key);

describe('compareVersions: lines', () => {
  it('marks added, removed and changed lines by position', () => {
    const from = version();
    const to = version({
      id: id(12),
      revisionNo: 2,
      lines: [{ ...line(1, '50.00'), quantity: '2.0000', taxable: '200.00' }, line(3, '50.00')],
    });

    const result = compareVersions(from, to, new Map());

    expect(result.lines.map((l) => [l.position, l.change])).toEqual([
      [1, 'changed'],
      [2, 'removed'],
      [3, 'added'],
    ]);

    const first = result.lines[0]!;
    expect(fieldOf(first.fields, 'quantity')).toMatchObject({
      from: '1.0000',
      to: '2.0000',
      change: 'changed',
    });
    expect(fieldOf(first.fields, 'lineTotal')).toMatchObject({
      from: '100.00',
      to: '200.00',
      change: 'changed',
    });
    expect(fieldOf(first.fields, 'description')).toMatchObject({
      from: 'Line 1',
      to: 'Line 1',
      change: 'same',
    });
    expect(fieldOf(first.fields, 'taxCode')).toMatchObject({
      from: 'VAT 13%',
      to: 'VAT 13%',
    });

    expect(fieldOf(result.lines[1]!.fields, 'description')).toEqual({
      key: 'description',
      label: 'Description',
      from: 'Line 2',
      to: null,
      change: 'removed',
    });
  });
});

describe('compareVersions: totals, terms and schedule', () => {
  it('compares totals, terms and schedule', () => {
    const from = version();
    const to = version({
      id: id(12),
      revisionNo: 2,
      validUntil: '2026-12-15',
      discount: { mode: 'pct', value: '5.0000' },
      paymentSchedule: [
        { label: 'Advance', percent: '50.0000', amount: '113.00' },
        { label: 'On delivery', percent: '50.0000', amount: '113.00' },
      ],
      totals: {
        subtotal: '100.00',
        discountAmount: '0.00',
        taxableAmount: '200.00',
        taxAmount: '26.00',
        total: '226.00',
        effectiveDiscountPct: '0.0000',
      },
    });

    const result = compareVersions(from, to, new Map());

    expect(result.totals.find((f) => f.key === 'total')).toMatchObject({
      from: '113.00',
      to: '226.00',
      change: 'changed',
    });
    expect(result.terms.find((f) => f.key === 'validUntil')).toMatchObject({
      from: '2026-11-30',
      to: '2026-12-15',
      change: 'changed',
    });
    expect(result.terms.find((f) => f.key === 'quotationDiscount')).toMatchObject({
      from: null,
      to: '5%',
      change: 'added',
    });
    expect(result.schedule.find((f) => f.key === 'milestone-1')).toMatchObject({
      from: 'Full payment: 100%',
      to: 'Advance: 50%',
      change: 'changed',
    });
    expect(result.schedule.find((f) => f.key === 'milestone-2')).toMatchObject({
      from: null,
      to: 'On delivery: 50%',
      change: 'added',
    });
  });
});

describe('compareVersions: cost figures', () => {
  it('leaves out cost figures the viewer cannot see', () => {
    const fullFrom = version();
    const fullTo = version({
      id: id(12),
      revisionNo: 2,
      lines: [{ ...line(1, '60.00'), quantity: '2.0000' }, line(2, '50.00')],
    });

    const hidden = compareVersions(
      withoutCostFigures(fullFrom),
      withoutCostFigures(fullTo),
      new Map(),
    );
    for (const compared of hidden.lines) {
      expect(compared.fields.some((f) => f.key === 'unitCost')).toBe(false);
    }
    expect(hidden.totals.some((f) => f.key === 'internalCostTotal')).toBe(false);
    expect(hidden.totals.some((f) => f.key === 'marginPct')).toBe(false);

    const shown = compareVersions(fullFrom, fullTo, new Map());
    expect(fieldOf(shown.lines[0]!.fields, 'unitCost')).toMatchObject({
      from: '50.00',
      to: '60.00',
      change: 'changed',
    });
    expect(shown.totals.map((f) => f.key)).toContain('internalCostTotal');
    expect(shown.totals.map((f) => f.key)).toContain('marginPct');
  });
});

describe('compareVersions: equal contents', () => {
  it('gives no change for two equal contents', () => {
    const from = version();
    const to = version({ id: id(12), revisionNo: 2 });

    const result = compareVersions(from, to, new Map());

    expect(result.from.revisionNo).toBe(1);
    expect(result.to.revisionNo).toBe(2);
    for (const compared of result.lines) expect(compared.change).toBe('same');
    expect(result.totals.every((f) => f.change === 'same')).toBe(true);
    expect(result.terms.every((f) => f.change === 'same')).toBe(true);
    expect(result.schedule.every((f) => f.change === 'same')).toBe(true);
  });
});

describe('compareVersions: rich text and payment terms', () => {
  it('shows rich text as plain text and names payment terms', () => {
    const from = version({ scope: '<p>Phase one</p>', paymentTermId: id(40) });
    const to = version({
      id: id(12),
      revisionNo: 2,
      scope: '<p>Phase one</p><p>Phase two</p>',
      paymentTermId: id(41),
    });

    const result = compareVersions(from, to, new Map([[id(40), 'Net 30']]));

    expect(result.terms.find((f) => f.key === 'scope')).toEqual({
      key: 'scope',
      label: 'Scope',
      from: 'Phase one',
      to: 'Phase one\nPhase two',
      change: 'changed',
    });
    expect(result.terms.find((f) => f.key === 'paymentTerm')).toMatchObject({
      from: 'Net 30',
      to: 'Inactive payment term',
    });
  });
});
