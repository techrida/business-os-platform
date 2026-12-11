import { describe, expect, it } from 'vitest';

import { QuotationCompareDtoSchema, QuotationCompareQuerySchema } from './quotation-compare.js';

const FROM = '11111111-1111-4111-8111-111111111111';
const TO = '22222222-2222-4222-8222-222222222222';

const answer = {
  quotationId: FROM,
  from: { versionId: FROM, revisionNo: 1, status: 'superseded' },
  to: { versionId: TO, revisionNo: 2, status: 'sent' },
  lines: [
    {
      position: 1,
      change: 'changed',
      fields: [
        { key: 'quantity', label: 'Quantity', from: '1.0000', to: '2.0000', change: 'changed' },
      ],
    },
  ],
  totals: [],
  terms: [],
  schedule: [],
};

describe('QuotationCompareQuerySchema', () => {
  it('accepts two version guids', () => {
    expect(QuotationCompareQuerySchema.parse({ from: FROM, to: TO })).toEqual({
      from: FROM,
      to: TO,
    });
  });

  it('refuses a missing to, a value that is not a guid, and an extra key', () => {
    expect(QuotationCompareQuerySchema.safeParse({ from: FROM }).success).toBe(false);
    expect(QuotationCompareQuerySchema.safeParse({ from: FROM, to: 'not-a-guid' }).success).toBe(
      false,
    );
    expect(QuotationCompareQuerySchema.safeParse({ from: FROM, to: TO, x: '1' }).success).toBe(
      false,
    );
  });
});

describe('QuotationCompareDtoSchema', () => {
  it('parses a changed line and refuses an unknown change kind', () => {
    expect(QuotationCompareDtoSchema.parse(answer).lines[0]?.change).toBe('changed');
    const moved = {
      ...answer,
      lines: [{ position: 1, change: 'moved', fields: [] }],
    };
    expect(QuotationCompareDtoSchema.safeParse(moved).success).toBe(false);
  });
});
