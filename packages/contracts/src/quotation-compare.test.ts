import { describe, expect, it } from 'vitest';
import { QuotationCompareQuerySchema, QuotationCompareDtoSchema } from './quotation-compare.js';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
describe('quotation compare contract', () => {
  it('parses the compare query and answer', () => {
    expect(QuotationCompareQuerySchema.parse({ from: id(1), to: id(2) })).toEqual({
      from: id(1),
      to: id(2),
    });
    for (const query of [
      { from: id(1) },
      { from: 'x', to: id(2) },
      { from: id(1), to: id(2), x: true },
    ]) {
      expect(QuotationCompareQuerySchema.safeParse(query).success).toBe(false);
    }
    const field = {
      key: 'quantity',
      label: 'Quantity',
      from: '1.0000',
      to: '2.0000',
      change: 'changed',
    };
    const answer = {
      quotationId: id(3),
      from: { versionId: id(1), revisionNo: 1, status: 'superseded' },
      to: { versionId: id(2), revisionNo: 2, status: 'draft' },
      lines: [{ position: 1, change: 'changed', fields: [field] }],
      totals: [],
      terms: [],
      schedule: [],
    };
    expect(QuotationCompareDtoSchema.parse(answer)).toEqual(answer);
    expect(
      QuotationCompareDtoSchema.safeParse({
        ...answer,
        lines: [{ position: 1, change: 'moved', fields: [field] }],
      }).success,
    ).toBe(false);
  });
});
