// @vitest-environment jsdom
import { type QuotationCompareDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { money } from '@/lib/kernel-format';
import { CompareTable } from './compare-table';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const numberSystems = { NPR: 'international', INR: 'international', USD: 'international' } as const;
const result: QuotationCompareDto = {
  quotationId: id(1),
  from: { versionId: id(2), revisionNo: 1, status: 'superseded' },
  to: { versionId: id(3), revisionNo: 2, status: 'draft' },
  lines: [
    {
      position: 1,
      change: 'changed',
      fields: [
        { key: 'quantity', label: 'Quantity', from: '1', to: '2', change: 'changed' },
        {
          key: 'description',
          label: 'Description',
          from: 'Unchanged text',
          to: 'Unchanged text',
          change: 'same',
        },
      ],
    },
    { position: 2, change: 'same', fields: [] },
    {
      position: 3,
      change: 'added',
      fields: [
        { key: 'description', label: 'Description', from: null, to: 'New line', change: 'added' },
      ],
    },
  ],
  totals: [{ key: 'total', label: 'Total', from: '113.00', to: '226.00', change: 'changed' }],
  terms: [],
  schedule: [],
};
function render(value: QuotationCompareDto = result) {
  const node = document.createElement('div');
  node.innerHTML = renderToStaticMarkup(
    <CompareTable
      result={value}
      fromCurrency="NPR"
      toCurrency="NPR"
      numberSystems={numberSystems}
    />,
  );
  return node;
}
describe('CompareTable', () => {
  it('shows only what changed, with marks, money and the empty state', () => {
    const node = render();
    const text = node.textContent;
    for (const label of ['Line 1', 'Changed', 'Line 3', 'Added', 'Rev 1', 'Rev 2'])
      expect(text).toContain(label);
    for (const label of ['Line 2', 'Unchanged text']) expect(text).not.toContain(label);
    expect(Array.from(node.querySelectorAll('h2')).map((n) => n.textContent)).toEqual([
      'Lines',
      'Totals',
    ]);
    expect(text).toContain(money('113.00', 'NPR', numberSystems));
    expect(text).toContain(money('226.00', 'NPR', numberSystems));
    const empty = render({
      ...result,
      lines: result.lines.map((l) => ({ ...l, change: 'same' })),
      totals: result.totals.map((f) => ({ ...f, change: 'same' })),
    });
    expect(empty.textContent).toContain('These two revisions are the same.');
    expect(empty.querySelector('table')).toBeNull();
  });
  it('renders removed values, cost percentages, long text and both currencies', () => {
    const node = render({
      ...result,
      lines: [
        {
          position: 4,
          change: 'removed',
          fields: [
            { key: 'unitPrice', label: 'Unit price', from: '100.00', to: null, change: 'removed' },
          ],
        },
      ],
      totals: [
        { key: 'marginPct', label: 'Margin %', from: '20.0000', to: '30.0000', change: 'changed' },
      ],
      terms: [{ key: 'scope', label: 'Scope', from: 'One\nTwo', to: 'Three', change: 'changed' }],
      schedule: [
        {
          key: 'milestone-1',
          label: 'Milestone 1',
          from: null,
          to: 'Full payment: 100%',
          change: 'added',
        },
      ],
    });
    expect(node.textContent).toContain('Removed');
    expect(node.textContent).toContain('Not set');
    expect(node.textContent).toContain('30.0000%');
    expect(node.textContent).toContain('One\nTwo');
    expect(Array.from(node.querySelectorAll('h2')).map((n) => n.textContent)).toEqual([
      'Lines',
      'Totals',
      'Terms',
      'Payment schedule',
    ]);
    const html = renderToStaticMarkup(
      <CompareTable
        result={result}
        fromCurrency="USD"
        toCurrency="NPR"
        numberSystems={numberSystems}
      />,
    );
    expect(html).toContain(money('113.00', 'USD', numberSystems));
    expect(html).toContain(money('226.00', 'NPR', numberSystems));
  });
});
