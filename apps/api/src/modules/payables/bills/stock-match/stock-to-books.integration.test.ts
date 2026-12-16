// The stock-to-books proof for the Wave 4 gate (P7 unit S27): a receipt, its bill and the price difference bring
// receipt clearing to zero. Real Postgres, real stock ledger, real posting engine and real bill approval.
import 'reflect-metadata';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createS27Fixture, type S27Fixture } from './test/stock-match.fixture';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 });

let f: S27Fixture;

beforeAll(async () => {
  f = await createS27Fixture();
}, 240_000);

afterAll(async () => {
  if (f) await f.stop();
});

describe('stock to books proof', () => {
  it('P1 a receipt, its bill and the price difference bring receipt clearing to zero', async () => {
    const w = await f.newWorld();
    await w.startValuation('2026-11-01');
    const r = await w.receive({
      item: w.items.CAB,
      quantity: '2',
      unitPrice: '100.00',
      receivedAt: '2026-11-02',
    });
    await w.sell(w.items.CAB, '1', '2026-11-03');
    const billId = await w.bill({
      poId: r.poId,
      invoiceDate: '2026-11-04',
      lines: [
        {
          poLineId: r.poLineId,
          quantity: '2',
          unitPrice: '120.00',
          taxCodeId: w.w.taxCodeCreditable,
          accountId: null,
        },
      ],
    });
    const line = await w.lineOf(billId);
    expect(line.grniClearedNpr).toBe('200.00');
    expect(line.varianceToStockNpr).toBe('20.00');
    expect(line.varianceToPpvNpr).toBe('20.00');

    expect(await w.balances()).toEqual({
      inventory: '120.00',
      grni: '0.00',
      expense: '120.00',
      equity: '0.00',
    });
    const clearing = await w.closeCheck('2026-11-30');
    expect(clearing.receiptClearing.some((row) => row.receiptId === r.receiptId)).toBe(false);
    expect(clearing.receiptClearingTotalNpr).toBe('0.00');
  });
});
