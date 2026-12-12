// Pure rules of the payables aging, the due rows and the vendor statement (P7 unit F12, tests R1 to R9). No database:
// every figure is built from `AsOfItem`, `DueReadRow` and `StatementReadRow` values, as the reads return them.
import { randomUUID } from 'node:crypto';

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

const VENDOR_A = '11111111-1111-4111-8111-111111111111';
const VENDOR_B = '22222222-2222-4222-8222-222222222222';
const AS_OF = '2026-12-05';

/** One open payable item as the as-of read returns it. */
const item = (over: Partial<AsOfItem> = {}): AsOfItem => ({
  openItemId: randomUUID(),
  vendorId: VENDOR_A,
  vendorName: 'A Co',
  sourceType: 'vendor_bill',
  currency: 'NPR',
  amount: '100.00',
  amountNpr: '100.00',
  open: '100.00',
  documentDate: '2026-10-01',
  dueDate: '2026-10-01',
  ...over,
});

describe('payablesAgingReport', () => {
  it('R1 buckets each open bill by days past due as of the date', () => {
    const report = payablesAgingReport(
      [
        item({ dueDate: '2026-12-10' }),
        item({ dueDate: '2026-11-20' }),
        item({ dueDate: '2026-10-20' }),
        item({ dueDate: '2026-09-20' }),
        item({ dueDate: '2026-08-01' }),
      ],
      [],
      AS_OF,
    );
    expect(report.asOf).toBe(AS_OF);
    expect(report.rows).toHaveLength(1);
    const [row] = report.rows;
    expect(row?.buckets).toEqual({
      current: '100.00',
      d1_30: '100.00',
      d31_60: '100.00',
      d61_90: '100.00',
      d91_plus: '100.00',
    });
    expect(row?.totalOpen).toBe('500.00');
    expect(row?.advances).toBe('0.00');
    expect(report.totalsNpr).toEqual({
      current: '100.00',
      d1_30: '100.00',
      d31_60: '100.00',
      d61_90: '100.00',
      d91_plus: '100.00',
    });
  });

  it('R2 a vendor with only an advance gets a row with empty buckets', () => {
    const report = payablesAgingReport(
      [],
      [
        item({
          sourceType: 'vendor_payment',
          amount: '250.00',
          amountNpr: '250.00',
          open: '250.00',
        }),
      ],
      AS_OF,
    );
    expect(report.rows).toHaveLength(1);
    const [row] = report.rows;
    expect(row?.buckets).toEqual({
      current: '0.00',
      d1_30: '0.00',
      d31_60: '0.00',
      d61_90: '0.00',
      d91_plus: '0.00',
    });
    expect(row?.advances).toBe('250.00');
    expect(row?.totalOpen).toBe('0.00');
    expect(row?.totalOpenNpr).toBe('0.00');
    expect(report.totalsNpr.current).toBe('0.00');
  });

  it('R3 currencies are separate rows and never added together', () => {
    const report = payablesAgingReport(
      [
        item({ currency: 'NPR', amountNpr: '100.00', dueDate: '2026-12-10' }),
        item({ currency: 'INR', amountNpr: '160.00', dueDate: '2026-12-10' }),
      ],
      [],
      AS_OF,
    );
    expect(report.rows).toHaveLength(2);
    expect(report.rows.map((row) => [row.currency, row.totalOpen])).toEqual([
      ['NPR', '100.00'],
      ['INR', '100.00'],
    ]);
    expect(report.totalsNpr.current).toBe('260.00');
  });

  it('R4 rows sort by vendor name, then id, then currency', () => {
    const report = payablesAgingReport(
      [
        item({ vendorId: VENDOR_B, vendorName: 'B Co', currency: 'NPR' }),
        item({ vendorId: VENDOR_A, vendorName: 'A Co', currency: 'USD', amountNpr: '16000.00' }),
        item({ vendorId: VENDOR_A, vendorName: 'A Co', currency: 'NPR' }),
        item({ vendorId: VENDOR_A, vendorName: 'A Co', currency: 'INR', amountNpr: '160.00' }),
      ],
      [],
      AS_OF,
    );
    expect(report.rows.map((row) => [row.vendor.name, row.currency])).toEqual([
      ['A Co', 'NPR'],
      ['A Co', 'INR'],
      ['A Co', 'USD'],
      ['B Co', 'NPR'],
    ]);
    expect(report.rows[0]?.vendor.id).toBe(VENDOR_A);
  });

  it('R5 openNpr is the NPR snapshot when fully open and pro rata otherwise', () => {
    expect(openNpr('100.00', '160.00', '100.00')).toBe('160.00');
    expect(openNpr('100.00', '160.00', '33.33')).toBe('53.33');
  });
});

describe('dueRow', () => {
  it('R6 dueRow subtracts the claim and never goes below zero', () => {
    const row: DueReadRow = {
      openItemId: randomUUID(),
      billId: randomUUID(),
      billNumber: 'BILL-1',
      vendorId: VENDOR_A,
      vendorName: 'A Co',
      dueDate: '2026-11-20',
      currency: 'NPR',
      open: '600.00',
      projectId: null,
      onHold: false,
    };
    expect(dueRow(row, '200.00')).toEqual({
      openItemId: row.openItemId,
      billId: row.billId,
      billNumber: 'BILL-1',
      vendor: { id: VENDOR_A, name: 'A Co' },
      dueDate: '2026-11-20',
      currency: 'NPR',
      outstanding: '600.00',
      requested: '200.00',
      payable: '400.00',
      projectId: null,
      onHold: false,
    });
    expect(dueRow(row, '700.00').payable).toBe('0.00');
  });
});

describe('statementLineKind', () => {
  it('R7 statementLineKind maps each source', () => {
    expect(
      statementLineKind({ sourceType: 'vendor_bill', direction: 'credit', paymentType: null }),
    ).toBe('bill');
    expect(
      statementLineKind({ sourceType: 'vendor_debit_note', direction: 'debit', paymentType: null }),
    ).toBe('debit_note');
    expect(
      statementLineKind({
        sourceType: 'vendor_payment',
        direction: 'debit',
        paymentType: 'advance',
      }),
    ).toBe('advance');
    expect(
      statementLineKind({
        sourceType: 'vendor_payment',
        direction: 'debit',
        paymentType: 'settlement',
      }),
    ).toBe('payment');
    expect(
      statementLineKind({ sourceType: 'vendor_payment', direction: 'debit', paymentType: null }),
    ).toBe('payment');
    expect(
      statementLineKind({ sourceType: 'vendor_payment', direction: 'credit', paymentType: null }),
    ).toBe('payment');
    expect(
      statementLineKind({ sourceType: 'credit_note_x', direction: 'credit', paymentType: null }),
    ).toBeNull();
  });
});

describe('vendorStatements', () => {
  const VENDOR = { id: VENDOR_A, name: 'A Co' };

  const statementRow = (over: Partial<StatementReadRow> = {}): StatementReadRow => ({
    openItemId: randomUUID(),
    sourceType: 'vendor_bill',
    direction: 'credit',
    currency: 'NPR',
    amount: '1000.00',
    documentDate: '2026-10-15',
    billNumber: 'BILL-1',
    payoutNumber: null,
    paymentType: null,
    ...over,
  });

  it('R8 the statement carries an opening balance and a running balance', () => {
    const statements = vendorStatements(
      VENDOR,
      [
        statementRow(),
        statementRow({
          sourceType: 'vendor_payment',
          direction: 'debit',
          amount: '400.00',
          documentDate: '2026-11-05',
          billNumber: null,
          payoutNumber: 'PV-1',
          paymentType: 'settlement',
        }),
        statementRow({ amount: '500.00', documentDate: '2026-11-10', billNumber: 'BILL-2' }),
      ],
      [],
      '2026-11-01',
      '2026-11-30',
    );
    expect(statements).toHaveLength(1);
    const [statement] = statements;
    expect(statement?.opening).toBe('1000.00');
    expect(statement?.closing).toBe('1100.00');
    expect(
      statement?.lines.map((line) => [line.kind, line.debit, line.credit, line.balance]),
    ).toEqual([
      ['payment', '400.00', '0.00', '600.00'],
      ['bill', '0.00', '500.00', '1100.00'],
    ]);
    expect(statement?.lines[1]?.number).toBe('BILL-2');
  });

  it('R9 the statement is one per currency and skips unknown sources', () => {
    const statements = vendorStatements(
      VENDOR,
      [
        statementRow({ currency: 'NPR', documentDate: '2026-11-03' }),
        statementRow({ currency: 'USD', amount: '40.00', documentDate: '2026-11-02' }),
        statementRow({
          sourceType: 'credit_note_x',
          direction: 'credit',
          amount: '99.00',
          documentDate: '2026-11-04',
        }),
      ],
      [],
      '2026-11-01',
      '2026-11-30',
    );
    expect(statements.map((statement) => statement.currency)).toEqual(['NPR', 'USD']);
    expect(statements[0]?.lines).toHaveLength(1);
    expect(statements[1]?.lines).toHaveLength(1);
    expect(statements[0]?.closing).toBe('1000.00');
    expect(statements[0]?.lines[0]?.kind).toBe('bill');
    expect(statements[1]?.closing).toBe('40.00');
  });
});
