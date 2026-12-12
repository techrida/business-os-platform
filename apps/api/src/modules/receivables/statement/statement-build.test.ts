import { describe, expect, it } from 'vitest';

import { buildStatementSections, type StatementItem } from './statement-build';

const item = (over: Partial<StatementItem> & Pick<StatementItem, 'amount' | 'documentDate'>) =>
  ({
    currency: 'NPR',
    direction: 'debit',
    sourceType: 'tax_invoice',
    number: null,
    dueDate: null,
    ...over,
  }) satisfies StatementItem;

describe('buildStatementSections', () => {
  it('computes the opening, running and closing balance', () => {
    const [section] = buildStatementSections(
      [
        item({ amount: '1000.00', documentDate: '2026-10-20' }),
        item({
          amount: '400.00',
          documentDate: '2026-11-02',
          direction: 'credit',
          sourceType: 'payment',
        }),
        item({ amount: '50.00', documentDate: '2026-11-10', sourceType: 'debit_note' }),
        item({
          amount: '30.00',
          documentDate: '2026-11-12',
          direction: 'credit',
          sourceType: 'credit_note',
        }),
      ],
      '2026-11-01',
    );
    expect(section).toMatchObject({
      currency: 'NPR',
      opening: '1000.00',
      totalDebit: '50.00',
      totalCredit: '430.00',
      closing: '620.00',
    });
    expect(section?.lines.map((line) => line.balance)).toEqual(['600.00', '650.00', '620.00']);
    expect(section?.lines.map((line) => line.kind)).toEqual([
      'payment',
      'debit_note',
      'credit_note',
    ]);
  });

  it('keeps one section per currency, sorted by code', () => {
    const sections = buildStatementSections(
      [
        item({ amount: '100.00', documentDate: '2026-11-01', currency: 'USD' }),
        item({ amount: '1000.00', documentDate: '2026-11-01', currency: 'NPR' }),
        item({
          amount: '250.00',
          documentDate: '2026-11-02',
          currency: 'USD',
          direction: 'credit',
          sourceType: 'payment',
        }),
        item({ amount: '40.00', documentDate: '2026-11-03', currency: 'USD' }),
      ],
      '2026-10-01',
    );
    expect(sections.map((section) => section.currency)).toEqual(['NPR', 'USD']);
    expect(sections[0]?.lines.map((line) => line.balance)).toEqual(['1000.00']);
    expect(sections[1]?.lines.map((line) => line.balance)).toEqual([
      '100.00',
      '-150.00',
      '-110.00',
    ]);
    expect(sections[1]?.closing).toBe('-110.00');
  });

  it('labels a payment reversal as a debit', () => {
    const [section] = buildStatementSections(
      [
        item({
          amount: '200.00',
          documentDate: '2026-11-01',
          direction: 'credit',
          sourceType: 'payment',
          number: 'RCPT-1',
        }),
        item({
          amount: '200.00',
          documentDate: '2026-11-05',
          direction: 'debit',
          sourceType: 'payment',
          number: 'RCPT-1',
        }),
      ],
      '2026-11-01',
    );
    expect(section?.lines.map((line) => line.kind)).toEqual(['payment', 'payment_reversed']);
    expect(section?.lines[1]).toMatchObject({
      debit: '200.00',
      credit: null,
      number: 'RCPT-1',
      dueDate: null,
    });
  });

  it('shows a currency with only older items as opening equals closing', () => {
    const [section] = buildStatementSections(
      [item({ amount: '100.00', documentDate: '2026-09-01', currency: 'USD' })],
      '2026-10-01',
    );
    expect(section).toMatchObject({
      currency: 'USD',
      opening: '100.00',
      closing: '100.00',
      lines: [],
    });
  });
});
