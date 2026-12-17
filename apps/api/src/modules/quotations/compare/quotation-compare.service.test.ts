import { QuotationCompareDtoSchema } from '@bos/contracts';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { QuotationCompareService } from './quotation-compare.service';
import { id, version } from './test/harness';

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
