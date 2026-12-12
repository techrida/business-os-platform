import {
  QuotationCompareDtoSchema,
  QuotationVersionDtoSchema,
  type QuotationVersionDto,
} from '@bos/contracts';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { QuotationCompareService } from './quotation-compare.service';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const line = (lineNo: number, unitCost: string | null) => ({
  lineNo,
  kind: null,
  hsCode: null,
  hsDescription: null,
  catalogItemId: null,
  description: `Line ${lineNo}`,
  uom: 'lot',
  quantity: '1',
  unitPrice: '100.00',
  unitCost,
  taxCodeId: id(30),
  gross: '100.00',
  discountAlloc: '0.00',
  taxable: '100.00',
});

/** A full version DTO as toQuotationVersionDto builds it: the cost figures present, one of them null. */
const version = (over: Partial<QuotationVersionDto> = {}): QuotationVersionDto =>
  QuotationVersionDtoSchema.parse({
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
    paymentSchedule: [],
    discount: null,
    lines: [line(1, '40.00'), line(2, null)],
    taxSummary: [{ taxCodeId: id(30), label: 'VAT 13%', rate: '13', base: '100.00', tax: '13.00' }],
    totals: {
      subtotal: '200.00',
      discountAmount: '0.00',
      taxableAmount: '200.00',
      taxAmount: '26.00',
      total: '226.00',
      effectiveDiscountPct: '0.0000',
    },
    internalCostTotal: '40.00',
    marginPct: '80.0000',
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

describe('QuotationCompareService', () => {
  it('refuses equal revisions before reading, passes a 404 through, reads payment terms only when needed', async () => {
    const drafting = { getVersion: vi.fn() };
    const reference = { listPaymentTerms: vi.fn().mockResolvedValue([]) };
    const service = new QuotationCompareService(drafting as never, reference as never);
    const first = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const rejected = await service
      .compare(id(10), { from: first, to: first.toUpperCase() })
      .catch((e: unknown) => e);
    expect(rejected).toBeInstanceOf(BadRequestException);
    expect((rejected as BadRequestException).getResponse()).toMatchObject({ code: 'same_version' });
    expect(drafting.getVersion).not.toHaveBeenCalled();
    expect(reference.listPaymentTerms).not.toHaveBeenCalled();
    for (const error of [new NotFoundException({ code: 'not_found' }), new ForbiddenException()]) {
      drafting.getVersion.mockRejectedValue(error);
      await expect(service.compare(id(10), { from: id(11), to: id(12) })).rejects.toBe(error);
    }
    drafting.getVersion
      .mockReset()
      .mockResolvedValueOnce(version())
      .mockResolvedValueOnce(version({ id: id(12), revisionNo: 2 }));
    const result = await service.compare(id(10), { from: id(11), to: id(12) });
    expect(result.from.versionId).toBe(id(11));
    expect(result.to.versionId).toBe(id(12));
    expect(drafting.getVersion.mock.calls).toEqual([
      [id(10), id(11)],
      [id(10), id(12)],
    ]);
    expect(reference.listPaymentTerms).not.toHaveBeenCalled();
    expect(QuotationCompareDtoSchema.parse(result)).toEqual(result);
  });
  it('loads payment names after both visible version reads and preserves caller order', async () => {
    const drafting = {
      getVersion: vi
        .fn()
        .mockResolvedValueOnce(version({ id: id(12), revisionNo: 2, paymentTermId: id(40) }))
        .mockResolvedValueOnce(version()),
    };
    const reference = {
      listPaymentTerms: vi.fn().mockResolvedValue([{ id: id(40), label: 'Net 30' }]),
    };
    const result = await new QuotationCompareService(drafting as never, reference as never).compare(
      id(10),
      { from: id(12), to: id(11) },
    );
    expect(reference.listPaymentTerms).toHaveBeenCalledOnce();
    expect(result.from.revisionNo).toBe(2);
    expect(result.to.revisionNo).toBe(1);
    expect(result.terms).toContainEqual(
      expect.objectContaining({ key: 'paymentTerm', from: 'Net 30', to: null, change: 'removed' }),
    );
  });
});
