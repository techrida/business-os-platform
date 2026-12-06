import { describe, expect, it } from 'vitest';

import { inboxChips, inboxSummaryCards } from './inbox-summary';

const of = (...types: string[]) => types.map((documentType) => ({ documentType, count: 1 }));

describe('inboxSummaryCards', () => {
  it('has no cards for an empty inbox', () => {
    expect(inboxSummaryCards([])).toEqual([]);
  });

  it('shows only the total when every request is one type', () => {
    const cards = inboxSummaryCards([{ documentType: 'tax_invoice', count: 2 }]);
    expect(cards.map((c) => [c.label, c.value])).toEqual([['Waiting for you', 2]]);
  });

  it('adds the largest types, biggest first, ties by label, and names them in plain words', () => {
    const cards = inboxSummaryCards(
      of('tax_invoice', 'quotation_version', 'quotation_version', 'credit_note', 'test_memo'),
    );
    expect(cards.map((c) => [c.label, c.value])).toEqual([
      ['Waiting for you', 5],
      ['Quotation', 2],
      ['Credit note', 1],
      ['Memo', 1],
    ]);
  });

  it('falls back to the raw key for a type without a label', () => {
    const cards = inboxSummaryCards(of('mystery_doc', 'tax_invoice', 'tax_invoice'));
    expect(cards.map((c) => c.label)).toEqual(['Waiting for you', 'Tax invoice', 'mystery_doc']);
  });
});

describe('inboxChips groups the types by chip in registry order and counts every bucket', () => {
  const types = [
    { documentType: 'purchase_request', label: 'Purchase request', chip: 'Purchases' },
    { documentType: 'po_amendment', label: 'PO amendment', chip: 'Purchases' },
    { documentType: 'test_memo', label: 'Memo', chip: 'Memos' },
    { documentType: 'vendor_bill', label: 'Vendor bill', chip: 'Bills' },
  ];
  const bucket = (
    documentType: string,
    age: 'under_day' | 'under_week' | 'week_or_more',
    count: number,
  ) => ({ documentType, state: 'pending' as const, age, count });

  it('sums the buckets per chip, appends unnamed types by key, and drops empty chips', () => {
    expect(
      inboxChips(
        [
          bucket('purchase_request', 'under_day', 2),
          bucket('purchase_request', 'under_week', 1),
          bucket('test_memo', 'week_or_more', 1),
          bucket('mystery_doc', 'under_day', 4),
          bucket('po_amendment', 'under_day', 0),
        ],
        types,
      ),
    ).toEqual([
      { chip: 'Purchases', count: 3, documentTypes: ['purchase_request', 'po_amendment'] },
      { chip: 'Memos', count: 1, documentTypes: ['test_memo'] },
      { chip: 'mystery_doc', count: 4, documentTypes: ['mystery_doc'] },
    ]);
  });

  it('has no chips for an empty summary', () => {
    expect(inboxChips([], types)).toEqual([]);
  });
});
