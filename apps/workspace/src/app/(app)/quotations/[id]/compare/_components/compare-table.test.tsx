import { QuotationCompareDtoSchema, type QuotationCompareDto } from '@bos/contracts';
import { DEFAULT_NUMBER_SYSTEMS } from '@bos/locale';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { money } from '@/lib/kernel-format';

import { CompareTable } from './compare-table';

const Q = '11111111-1111-4111-8111-111111111111';
const V1 = '22222222-2222-4222-8222-222222222221';
const V2 = '22222222-2222-4222-8222-222222222222';

function compare(over: Record<string, unknown> = {}): QuotationCompareDto {
  return QuotationCompareDtoSchema.parse({
    quotationId: Q,
    from: { versionId: V1, revisionNo: 1, status: 'superseded' },
    to: { versionId: V2, revisionNo: 2, status: 'sent' },
    lines: [
      {
        position: 1,
        change: 'changed',
        fields: [
          { key: 'quantity', label: 'Quantity', from: '1.0000', to: '2.0000', change: 'changed' },
        ],
      },
      {
        position: 2,
        change: 'same',
        fields: [
          { key: 'quantity', label: 'Quantity', from: '1.0000', to: '1.0000', change: 'same' },
        ],
      },
      {
        position: 3,
        change: 'added',
        fields: [
          { key: 'description', label: 'Description', from: null, to: 'Line 3', change: 'added' },
        ],
      },
    ],
    totals: [
      { key: 'subtotal', label: 'Subtotal', from: '113.00', to: '226.00', change: 'changed' },
      { key: 'total', label: 'Total', from: '113.00', to: '226.00', change: 'changed' },
    ],
    terms: [],
    schedule: [],
    ...over,
  });
}

describe('CompareTable', () => {
  it('shows only what changed, with marks, money and the empty state', () => {
    const html = renderToStaticMarkup(
      <CompareTable
        result={compare()}
        fromCurrency="NPR"
        toCurrency="NPR"
        numberSystems={DEFAULT_NUMBER_SYSTEMS}
      />,
    );

    expect(html).toContain('Line 1');
    expect(html).toContain('Changed');
    expect(html).toContain('Line 3');
    expect(html).toContain('Added');
    expect(html).not.toContain('Line 2');
    expect(html).toContain(money('226.00', 'NPR', DEFAULT_NUMBER_SYSTEMS));
    expect(html).toContain('Lines');
    expect(html).toContain('Totals');
    expect(html).not.toContain('Terms');
    expect(html).not.toContain('Payment schedule');
    expect(html).toContain('Rev 1');
    expect(html).toContain('Rev 2');

    const same = renderToStaticMarkup(
      <CompareTable
        result={compare({
          lines: [
            {
              position: 1,
              change: 'same',
              fields: [
                {
                  key: 'quantity',
                  label: 'Quantity',
                  from: '1.0000',
                  to: '1.0000',
                  change: 'same',
                },
              ],
            },
          ],
          totals: [{ key: 'total', label: 'Total', from: '113.00', to: '113.00', change: 'same' }],
        })}
        fromCurrency="NPR"
        toCurrency="NPR"
        numberSystems={DEFAULT_NUMBER_SYSTEMS}
      />,
    );
    expect(same).toContain('These two revisions are the same.');
    expect(same).not.toContain('<table');
  });
});
