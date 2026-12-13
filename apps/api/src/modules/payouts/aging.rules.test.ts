import { describe, expect, it } from 'vitest';

import {
  dueRow,
  openNpr,
  payablesAgingReport,
  statementLineKind,
  vendorStatements,
  type AsOfItem,
  type DueReadRow,
  type StatementReadRow,
} from './aging.rules';

const today = '2026-12-05';
const item = (patch: Partial<AsOfItem> = {}): AsOfItem => ({
  openItemId: 'i',
  vendorId: 'v',
  vendorName: 'A Co',
  sourceType: 'vendor_bill',
  currency: 'NPR',
  amount: '100.00',
  amountNpr: '100.00',
  open: '100.00',
  documentDate: '2026-08-01',
  dueDate: '2026-12-10',
  ...patch,
});
const zero = {
  current: '0.00',
  d1_15: '0.00',
  d16_30: '0.00',
  d31_60: '0.00',
  d61_90: '0.00',
  d91_plus: '0.00',
};
const statementRow = (patch: Partial<StatementReadRow> = {}): StatementReadRow => ({
  openItemId: 'i',
  sourceType: 'vendor_bill',
  direction: 'credit',
  currency: 'NPR',
  amount: '1000.00',
  documentDate: '2026-10-15',
  billNumber: 'B1',
  payoutNumber: null,
  paymentType: null,
  ...patch,
});

describe('payablesAgingReport', () => {
  it('buckets each open bill by days past due as of the date', () => {
    const dates = [
      '2026-12-10',
      '2026-11-20',
      '2026-11-19',
      '2026-10-20',
      '2026-09-20',
      '2026-08-01',
    ];
    const r = payablesAgingReport(
      dates.map((dueDate) => item({ dueDate })),
      [],
      today,
    );
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]!.buckets).toEqual(
      Object.fromEntries(Object.keys(zero).map((k) => [k, '100.00'])),
    );
    expect(r.rows[0]!.totalOpen).toBe('600.00');
  });
  it.each([
    ['2026-11-20', 'd1_15'],
    ['2026-11-19', 'd16_30'],
    ['2026-11-05', 'd16_30'],
    ['2026-11-04', 'd31_60'],
  ] as const)('keeps the current AR boundary for %s in %s', (dueDate, bucket) => {
    expect(payablesAgingReport([item({ dueDate })], [], today).rows[0]!.buckets).toEqual({
      ...zero,
      [bucket]: '100.00',
    });
  });
  it('a vendor with only an advance gets a row with empty buckets', () => {
    const r = payablesAgingReport(
      [],
      [item({ sourceType: 'vendor_payment', open: '250.00' })],
      today,
    ).rows[0]!;
    expect(r).toMatchObject({
      buckets: zero,
      advances: '250.00',
      totalOpen: '0.00',
      totalOpenNpr: '0.00',
    });
  });
  it('currencies are separate rows and never added together', () => {
    const r = payablesAgingReport(
      [item(), item({ currency: 'INR', amountNpr: '160.00' })],
      [],
      today,
    );
    expect(r.rows.map((x) => [x.currency, x.totalOpen])).toEqual([
      ['NPR', '100.00'],
      ['INR', '100.00'],
    ]);
    expect(r.totalsNpr.current).toBe('260.00');
  });
  it('rows sort by vendor name, then id, then currency', () => {
    const r = payablesAgingReport(
      [
        item({ vendorName: 'B Co' }),
        item({ vendorId: 'z' }),
        item({ vendorId: 'a', currency: 'USD' }),
        item({ vendorId: 'a', currency: 'INR' }),
        item({ vendorId: 'a' }),
      ],
      [],
      today,
    );
    expect(r.rows.map((x) => [x.vendor.name, x.vendor.id, x.currency])).toEqual([
      ['A Co', 'a', 'NPR'],
      ['A Co', 'a', 'INR'],
      ['A Co', 'a', 'USD'],
      ['A Co', 'z', 'NPR'],
      ['B Co', 'v', 'NPR'],
    ]);
  });
});
describe('openNpr', () => {
  it('openNpr is the NPR snapshot when fully open and pro rata otherwise', () => {
    expect(openNpr('100.00', '160.00', '100.00')).toBe('160.00');
    expect(openNpr('100.00', '160.00', '33.33')).toBe('53.33');
  });
});
describe('dueRow', () => {
  it('dueRow subtracts the claim and never goes below zero', () => {
    const r: DueReadRow = {
      openItemId: 'i',
      billId: 'b',
      billNumber: 'B1',
      vendorId: 'v',
      vendorName: 'V',
      dueDate: today,
      currency: 'NPR',
      open: '600.00',
      projectId: null,
      onHold: false,
    };
    expect(dueRow(r, '200.00')).toMatchObject({
      outstanding: '600.00',
      requested: '200.00',
      payable: '400.00',
    });
    expect(dueRow(r, '700.00').payable).toBe('0.00');
  });
});
describe('statementLineKind', () => {
  it('statementLineKind maps each source', () => {
    for (const [sourceType, direction, paymentType, kind] of [
      ['vendor_bill', 'credit', null, 'bill'],
      ['vendor_debit_note', 'debit', null, 'debit_note'],
      ['vendor_payment', 'debit', 'advance', 'advance'],
      ['vendor_payment', 'debit', null, 'payment'],
      ['vendor_payment', 'credit', 'advance', 'payment'],
      ['unknown', 'credit', null, null],
    ] as const)
      expect(statementLineKind({ sourceType, direction, paymentType })).toBe(kind);
  });
});
describe('vendorStatements', () => {
  it('the statement carries an opening balance and a running balance', () => {
    const [s] = vendorStatements(
      { id: 'v', name: 'V' },
      [
        statementRow(),
        statementRow({
          sourceType: 'vendor_payment',
          direction: 'debit',
          amount: '400.00',
          documentDate: '2026-11-05',
          payoutNumber: 'P1',
        }),
        statementRow({ amount: '500.00', documentDate: '2026-11-10' }),
      ],
      [],
      '2026-11-01',
      today,
    );
    expect(s).toMatchObject({ opening: '1000.00', closing: '1100.00', advanceBalance: '0.00' });
    expect(s!.lines.map((x) => x.balance)).toEqual(['600.00', '1100.00']);
  });
  it('the statement is one per currency and skips unknown sources', () => {
    const s = vendorStatements(
      { id: 'v', name: 'V' },
      [
        statementRow({ currency: 'USD' }),
        statementRow(),
        statementRow({ sourceType: 'credit_note_x', amount: '999.00' }),
      ],
      [],
      '2026-10-01',
      today,
    );
    expect(s.map((x) => x.currency)).toEqual(['NPR', 'USD']);
    expect(s.map((x) => x.closing)).toEqual(['1000.00', '1000.00']);
    expect(s.every((x) => x.lines.length === 1)).toBe(true);
  });
});
