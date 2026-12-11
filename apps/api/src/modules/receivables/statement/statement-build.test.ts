import { describe, expect, it } from 'vitest';
import { buildStatementSections, type StatementItem } from './statement-build';

function item(overrides: Partial<StatementItem> = {}): StatementItem {
  return {
    currency: 'NPR',
    direction: 'debit',
    sourceType: 'tax_invoice',
    number: 'INV-1',
    amount: '1000.00',
    documentDate: '2026-10-20',
    dueDate: '2026-12-01',
    ...overrides,
  };
}
describe('statement sections', () => {
  it('computes the opening, running and closing balance', () => {
    const [section] = buildStatementSections(
      [
        item(),
        item({
          direction: 'credit',
          sourceType: 'payment',
          amount: '400.00',
          documentDate: '2026-11-02',
        }),
        item({ sourceType: 'debit_note', amount: '50.00', documentDate: '2026-11-10' }),
        item({
          direction: 'credit',
          sourceType: 'credit_note',
          amount: '30.00',
          documentDate: '2026-11-12',
        }),
      ],
      '2026-11-01',
    );
    expect(section).toMatchObject({
      opening: '1000.00',
      totalDebit: '50.00',
      totalCredit: '430.00',
      closing: '620.00',
    });
    expect(section?.lines.map((l) => l.balance)).toEqual(['600.00', '650.00', '620.00']);
    expect(section?.lines.map((l) => l.kind)).toEqual(['payment', 'debit_note', 'credit_note']);
  });
  it('keeps one section per currency, sorted by code', () => {
    const sections = buildStatementSections(
      [
        item({ currency: 'USD', amount: '7.01' }),
        item({ amount: '1.01' }),
        item({ currency: 'USD', amount: '0.01' }),
      ],
      '2026-10-01',
    );
    expect(sections.map((s) => [s.currency, s.closing])).toEqual([
      ['NPR', '1.01'],
      ['USD', '7.02'],
    ]);
    expect(sections.map((s) => s.lines.length)).toEqual([1, 2]);
  });
  it('labels a payment reversal as a debit', () => {
    const [section] = buildStatementSections(
      [
        item({ sourceType: 'payment', direction: 'credit', amount: '200.00', number: 'RCPT-1' }),
        item({ sourceType: 'payment', amount: '200.00', number: 'RCPT-1' }),
      ],
      '2026-10-01',
    );
    expect(section?.lines.map((l) => l.kind)).toEqual(['payment', 'payment_reversed']);
    expect(section?.lines[1]).toMatchObject({
      debit: '200.00',
      credit: null,
      number: 'RCPT-1',
      dueDate: null,
      balance: '0.00',
    });
  });
  it('shows a currency with only older items as opening equals closing', () => {
    expect(
      buildStatementSections([item({ currency: 'USD', amount: '100.00' })], '2026-11-01'),
    ).toEqual([
      {
        currency: 'USD',
        opening: '100.00',
        lines: [],
        totalDebit: '0.00',
        totalCredit: '0.00',
        closing: '100.00',
      },
    ]);
  });
});
