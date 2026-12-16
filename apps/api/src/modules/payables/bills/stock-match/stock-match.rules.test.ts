import { describe, expect, it } from 'vitest';

import { Dec } from '@bos/money-rules';

import { billComponentAmounts } from '../../../gl/loaders/bill-npr';
import {
  activationLotSplit,
  allocateOnHand,
  fillLots,
  lineVariance,
  varianceComponents,
  type ReceiptLot,
} from './stock-match.rules';

const d = (v: string | number) => new Dec(v);
const money = (v: Dec) => v.toFixed(2);

describe('stock match rules', () => {
  it('R1 all covered: the whole difference goes to stock', () => {
    const v = lineVariance({
      expenseNpr: d(1100),
      grniClearedNpr: d(1000),
      billedQuantity: d(10),
      coveredQuantity: d(10),
      poolValueNpr: d(5000),
    });
    expect(money(v.varianceNpr)).toBe('100.00');
    expect(money(v.toStockNpr)).toBe('100.00');
    expect(money(v.toPpvNpr)).toBe('0.00');
  });

  it('R2 none covered: the whole difference is price variance', () => {
    const up = lineVariance({
      expenseNpr: d(1100),
      grniClearedNpr: d(1000),
      billedQuantity: d(10),
      coveredQuantity: d(0),
      poolValueNpr: d(5000),
    });
    expect(money(up.varianceNpr)).toBe('100.00');
    expect(money(up.toStockNpr)).toBe('0.00');
    expect(money(up.toPpvNpr)).toBe('100.00');
    const down = lineVariance({
      expenseNpr: d(950),
      grniClearedNpr: d(1000),
      billedQuantity: d(10),
      coveredQuantity: d(0),
      poolValueNpr: d(5000),
    });
    expect(money(down.varianceNpr)).toBe('-50.00');
    expect(money(down.toStockNpr)).toBe('0.00');
    expect(money(down.toPpvNpr)).toBe('-50.00');
  });

  it('R3 part covered: split by quantity, half-up, summing to the variance', () => {
    const up = lineVariance({
      expenseNpr: d('1000.00'),
      grniClearedNpr: d('900.00'),
      billedQuantity: d(3),
      coveredQuantity: d(1),
      poolValueNpr: d(5000),
    });
    expect(money(up.varianceNpr)).toBe('100.00');
    expect(money(up.toStockNpr)).toBe('33.33');
    expect(money(up.toPpvNpr)).toBe('66.67');
    const down = lineVariance({
      expenseNpr: d('800.00'),
      grniClearedNpr: d('900.00'),
      billedQuantity: d(3),
      coveredQuantity: d(1),
      poolValueNpr: d(5000),
    });
    expect(money(down.varianceNpr)).toBe('-100.00');
    expect(money(down.toStockNpr)).toBe('-33.33');
    expect(money(down.toPpvNpr)).toBe('-66.67');
  });

  it('R4 a serial unit already delivered counts as not covered; a decrease never empties a pool below zero', () => {
    const part = lineVariance({
      expenseNpr: d('1200.00'),
      grniClearedNpr: d('1000.00'),
      billedQuantity: d(2),
      coveredQuantity: d(1),
      poolValueNpr: d(5000),
    });
    expect(money(part.varianceNpr)).toBe('200.00');
    expect(money(part.toStockNpr)).toBe('100.00');
    expect(money(part.toPpvNpr)).toBe('100.00');
    const capped = lineVariance({
      expenseNpr: d('500.00'),
      grniClearedNpr: d('1000.00'),
      billedQuantity: d(2),
      coveredQuantity: d(2),
      poolValueNpr: d('200.00'),
    });
    expect(money(capped.varianceNpr)).toBe('-500.00');
    expect(money(capped.toStockNpr)).toBe('-200.00');
    expect(money(capped.toPpvNpr)).toBe('-300.00');
  });

  it('R5 an FX-only difference is a variance like a price difference', () => {
    const [amount] = billComponentAmounts({
      currency: 'USD',
      fxRate: '134.000000',
      payableTotalNpr: '134000.00',
      tdsTotal: '0.00',
      lines: [
        {
          lineId: 'line-1',
          accountId: null,
          projectId: null,
          costCenterId: null,
          taxCodeId: 'tax-1',
          withholdingCodeId: null,
          net: '1000.00',
          vat: '0.00',
          creditable: true,
          tds: '0.00',
        },
      ],
    });
    expect(money(amount!.expenseNpr)).toBe('134000.00');
    const lot: ReceiptLot = {
      receiptLineId: '00000000-0000-4000-8000-000000000011',
      receiptId: '00000000-0000-4000-8000-000000000012',
      receivedOn: '2026-11-02',
      netQuantity: '10',
      netValueNpr: '133000.00',
    };
    const filled = fillLots([lot], d(0), d(10));
    const cleared = filled.parts.reduce((sum, p) => sum.plus(p.valueNpr), d(0));
    expect(money(cleared)).toBe('133000.00');
    const v = lineVariance({
      expenseNpr: amount!.expenseNpr,
      grniClearedNpr: cleared,
      billedQuantity: d(10),
      coveredQuantity: d(10),
      poolValueNpr: d('133000.00'),
    });
    expect(money(v.varianceNpr)).toBe('1000.00');
    expect(money(v.toStockNpr)).toBe('1000.00');
    expect(money(v.toPpvNpr)).toBe('0.00');
    const categoryId = '00000000-0000-4000-8000-000000000351';
    const components = varianceComponents(
      [
        {
          categoryId,
          projectId: null,
          toStockNpr: v.toStockNpr,
          toPpvNpr: v.toPpvNpr,
        },
      ],
      'USD',
      '134.000000',
    );
    expect(components).toEqual([
      {
        key: 'stock_up',
        amount: '7.46',
        amountNpr: '1000.00',
        link: { ownerType: 'catalog_category', ownerId: categoryId },
      },
    ]);
  });

  it('R6 the variance base is net plus VAT that cannot be claimed', () => {
    const amountsFor = (creditable: boolean) =>
      billComponentAmounts({
        currency: 'NPR',
        fxRate: '1.000000',
        payableTotalNpr: '1130.00',
        tdsTotal: '0.00',
        lines: [
          {
            lineId: 'line-1',
            accountId: null,
            projectId: null,
            costCenterId: null,
            taxCodeId: 'tax-1',
            withholdingCodeId: null,
            net: '1000.00',
            vat: '130.00',
            creditable,
            tds: '0.00',
          },
        ],
      })[0]!;
    const nonCreditable = amountsFor(false);
    expect(money(nonCreditable.expenseNpr)).toBe('1130.00');
    const charged = lineVariance({
      expenseNpr: nonCreditable.expenseNpr,
      grniClearedNpr: d('1000.00'),
      billedQuantity: d(10),
      coveredQuantity: d(10),
      poolValueNpr: d(5000),
    });
    expect(money(charged.varianceNpr)).toBe('130.00');
    const creditable = amountsFor(true);
    const noVariance = lineVariance({
      expenseNpr: creditable.expenseNpr,
      grniClearedNpr: d('1000.00'),
      billedQuantity: d(10),
      coveredQuantity: d(10),
      poolValueNpr: d(5000),
    });
    expect(money(noVariance.varianceNpr)).toBe('0.00');
  });

  it('R7 fillLots clears oldest lots first and leaves no cent behind', () => {
    const a: ReceiptLot = {
      receiptLineId: '00000000-0000-4000-8000-000000000021',
      receiptId: '00000000-0000-4000-8000-000000000022',
      receivedOn: '2026-11-01',
      netQuantity: '3',
      netValueNpr: '100.00',
    };
    const b: ReceiptLot = {
      receiptLineId: '00000000-0000-4000-8000-000000000023',
      receiptId: '00000000-0000-4000-8000-000000000024',
      receivedOn: '2026-11-02',
      netQuantity: '2',
      netValueNpr: '50.00',
    };
    const lots = [a, b];
    const values = [0, 1, 2].map((already) => {
      const out = fillLots(lots, d(already), d(1));
      expect(out.parts).toHaveLength(1);
      expect(out.parts[0]!.receiptLineId).toBe(a.receiptLineId);
      expect(out.beyond.toFixed(2)).toBe('0.00');
      return money(out.parts[0]!.valueNpr);
    });
    expect(values).toEqual(['33.33', '33.34', '33.33']);
    const next = fillLots(lots, d(3), d(2));
    expect(next.parts).toHaveLength(1);
    expect(next.parts[0]!.receiptLineId).toBe(b.receiptLineId);
    expect(money(next.parts[0]!.valueNpr)).toBe('50.00');
    const extra = fillLots(lots, d(5), d(1));
    expect(extra.parts).toEqual([]);
    expect(money(extra.beyond)).toBe('1.00');
  });

  it('R8 allocateOnHand fills newest lots first', () => {
    const a: ReceiptLot = {
      receiptLineId: '00000000-0000-4000-8000-000000000031',
      receiptId: '00000000-0000-4000-8000-000000000032',
      receivedOn: '2026-11-01',
      netQuantity: '3',
      netValueNpr: '300.00',
    };
    const b: ReceiptLot = {
      receiptLineId: '00000000-0000-4000-8000-000000000033',
      receiptId: '00000000-0000-4000-8000-000000000034',
      receivedOn: '2026-11-02',
      netQuantity: '2',
      netValueNpr: '200.00',
    };
    const four = allocateOnHand([a, b], d(4));
    expect(four.inStock.map(money)).toEqual(['2.00', '2.00']);
    expect(money(four.uncovered)).toBe('0.00');
    const seven = allocateOnHand([a, b], d(7));
    expect(seven.inStock.map(money)).toEqual(['3.00', '2.00']);
    expect(money(seven.uncovered)).toBe('2.00');
  });

  it('R9 activationLotSplit gives the four positions of a lot', () => {
    const lot4: ReceiptLot = {
      receiptLineId: '00000000-0000-4000-8000-000000000041',
      receiptId: '00000000-0000-4000-8000-000000000042',
      receivedOn: '2026-11-01',
      netQuantity: '4',
      netValueNpr: '400.00',
    };
    const first = activationLotSplit({ lot: lot4, billedQuantity: d(1), inStockQuantity: d(2) });
    expect(money(first.billedInStockNpr)).toBe('0.00');
    expect(money(first.unbilledInStockNpr)).toBe('200.00');
    expect(money(first.unbilledUsedNpr)).toBe('100.00');
    const lot2: ReceiptLot = {
      receiptLineId: '00000000-0000-4000-8000-000000000043',
      receiptId: '00000000-0000-4000-8000-000000000044',
      receivedOn: '2026-11-01',
      netQuantity: '2',
      netValueNpr: '200.00',
    };
    const second = activationLotSplit({ lot: lot2, billedQuantity: d(1), inStockQuantity: d(2) });
    expect(money(second.billedInStockNpr)).toBe('100.00');
    expect(money(second.unbilledInStockNpr)).toBe('100.00');
    expect(money(second.unbilledUsedNpr)).toBe('0.00');
    const components = varianceComponents(
      [
        {
          categoryId: '00000000-0000-4000-8000-000000000052',
          projectId: null,
          toStockNpr: d('0.00'),
          toPpvNpr: d('20.00'),
        },
        {
          categoryId: '00000000-0000-4000-8000-000000000051',
          projectId: null,
          toStockNpr: d('50.00'),
          toPpvNpr: d('0.00'),
        },
      ],
      'NPR',
      '1',
    );
    expect(components.map((c) => c.key)).toEqual(['stock_up', 'ppv_loss']);
    expect(components.map((c) => c.amountNpr)).toEqual(['50.00', '20.00']);
  });
});
