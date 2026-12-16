// Integration tests of bills against stock receipts (P7 unit S27), against the real database and real services.
import 'reflect-metadata';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  createS27Fixture,
  httpErrorOf,
  type S27Fixture,
} from './test/stock-match.fixture';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 });

let f: S27Fixture;

beforeAll(async () => {
  f = await createS27Fixture();
}, 240_000);

afterAll(async () => {
  if (f) await f.stop();
});

describe('stock match integration', () => {
  it('I1 a stock line needs no expense account once valuation has started', async () => {
    const w = await f.newWorld();
    await w.startValuation('2026-11-01');
    const r = await w.receive({
      item: w.items.CAB,
      quantity: '10',
      unitPrice: '100.00',
      receivedAt: '2026-11-02',
    });
    const created = await w.createBill(
      {
        poId: r.poId,
        invoiceDate: '2026-11-03',
        lines: [
          { poLineId: r.poLineId, quantity: '10', unitPrice: '100.00', accountId: null },
        ],
      },
      { submit: false },
    );
    const line = await w.lineOf(created.billId);
    expect(line.stockMatched).toBe(true);
    expect(line.accountId).toBeNull();

    const error = await httpErrorOf(
      w.createBill(
        {
          invoiceDate: '2026-11-03',
          lines: [{ quantity: '1', unitPrice: '100.00', accountId: null }],
        },
        { submit: false },
      ),
    );
    expect(error.getStatus()).toBe(422);
    expect(error.getResponse()).toMatchObject({
      code: 'EXPENSE_ACCOUNT_INVALID',
      message: 'Line 1: choose the expense account this line is booked to.',
    });
  });
});
