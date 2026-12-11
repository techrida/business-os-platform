// Unit tests of QuotationCompareService (C33) with DraftingService and ReferenceService mocked: equal ids are
// refused before either version is read, a 404 from the version read passes through, and payment terms are read
// only when a version names one.
import { QuotationVersionDtoSchema, type QuotationVersionDto } from '@bos/contracts';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { QuotationCompareService } from './quotation-compare.service';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const V1 = '4f6c7a5e-0d52-4d1e-9d8a-3f1d2c3b4a5f';
const V2 = '9b1c2d3e-4f50-4a6b-8c7d-0e1f2a3b4c5d';
const Q = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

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

/** A full version DTO as toQuotationVersionDto builds it. */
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

function setup() {
  const drafting = { getVersion: vi.fn() };
  const reference = { listPaymentTerms: vi.fn().mockResolvedValue([]) };
  return {
    drafting,
    reference,
    service: new QuotationCompareService(drafting as never, reference as never),
  };
}

describe('QuotationCompareService', () => {
  it('refuses equal revisions before reading, passes a 404 through, reads payment terms only when needed', async () => {
    const { drafting, reference, service } = setup();

    const same = await service
      .compare(Q, { from: V1, to: V1.toUpperCase() })
      .catch((error: unknown) => error);
    expect(same).toBeInstanceOf(BadRequestException);
    expect((same as BadRequestException).getStatus()).toBe(400);
    expect((same as BadRequestException).getResponse()).toMatchObject({ code: 'same_version' });
    expect(drafting.getVersion).not.toHaveBeenCalled();

    drafting.getVersion.mockRejectedValue(new NotFoundException({ code: 'not_found' }));
    const missing = await service.compare(Q, { from: V1, to: V2 }).catch((error: unknown) => error);
    expect(missing).toBeInstanceOf(NotFoundException);

    drafting.getVersion.mockReset();
    drafting.getVersion.mockImplementation((_quotationId: string, versionId: string) =>
      Promise.resolve(versionId === V1 ? version({ id: V1 }) : version({ id: V2, revisionNo: 2 })),
    );
    reference.listPaymentTerms.mockClear();

    const result = await service.compare(Q, { from: V1, to: V2 });

    expect(reference.listPaymentTerms).not.toHaveBeenCalled();
    expect(result.from.versionId).toBe(V1);
    expect(result.to.versionId).toBe(V2);
  });
});
