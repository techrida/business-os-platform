// Pure rules of the payables aging, the due rows and the vendor statement (P7 unit F12, tests R1 to R9). No database:
// every figure is built from `AsOfItem`, `DueReadRow` and `StatementReadRow` values, as the reads return them.
import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  openNpr,
  payablesAgingReport,
  type AsOfItem,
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
      [item({ sourceType: 'vendor_payment', amount: '250.00', amountNpr: '250.00', open: '250.00' })],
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
        item({ currency: 'NPR', amountNpr: '100.00' }),
        item({ currency: 'INR', amountNpr: '160.00' }),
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
