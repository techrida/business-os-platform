import { describe, expect, it } from 'vitest';

import {
  canTransitionStockTransfer,
  CreateStockTransferBodySchema,
  ReceiveStockTransferBodySchema,
  STOCK_TRANSFER_STATUSES,
  STOCK_TRANSFER_TRANSITIONS,
  StockTransferLineBodySchema,
  StockTransferViewSchema,
  type StockTransferStatus,
} from './transfers.js';

const id = '00000000-0000-4000-8000-000000000001';
const line = { itemId: id, fromLocationId: id, quantity: '1' };

describe('stock transfer contracts', () => {
  it('allows exactly the stock transfer transitions of the table', () => {
    const expected: Record<StockTransferStatus, readonly StockTransferStatus[]> = {
      draft: ['dispatched', 'received', 'cancelled'],
      dispatched: ['received'],
      received: [],
      cancelled: [],
    };

    for (const from of STOCK_TRANSFER_STATUSES) {
      for (const to of STOCK_TRANSFER_STATUSES) {
        expect(canTransitionStockTransfer(from, to), `${from} -> ${to}`).toBe(
          expected[from].includes(to),
        );
      }
    }

    expect(STOCK_TRANSFER_TRANSITIONS).toEqual(expected);
    expect(canTransitionStockTransfer('draft', 'received')).toBe(true);
    expect(canTransitionStockTransfer('dispatched', 'cancelled')).toBe(false);
  });

  it('parses transfer bodies', () => {
    expect(
      CreateStockTransferBodySchema.safeParse({ fromWarehouseId: id, toWarehouseId: id, lines: [] })
        .success,
    ).toBe(false);
    expect(StockTransferLineBodySchema.safeParse({ ...line, quantity: '0' }).success).toBe(false);
    expect(
      CreateStockTransferBodySchema.safeParse({
        fromWarehouseId: id,
        toWarehouseId: id,
        lines: [line],
        extra: 1,
      }).success,
    ).toBe(false);
    expect(StockTransferLineBodySchema.safeParse(line).success).toBe(true);
    expect(
      ReceiveStockTransferBodySchema.safeParse({
        receivedOn: '2026-01-01',
        expectedVersion: 1,
        lines: [],
      }).success,
    ).toBe(false);
    expect(
      StockTransferViewSchema.safeParse({
        id,
        number: null,
        fromWarehouseCode: 'A',
        toWarehouseCode: 'B',
        status: 'draft',
        dispatchedOn: null,
        receivedOn: null,
        fromWarehouseId: id,
        toWarehouseId: id,
        note: null,
        version: 1,
        lines: [],
        can: { edit: true, dispatch: true, receive: false, cancel: true },
        extra: true,
      }).success,
    ).toBe(false);
  });
});
