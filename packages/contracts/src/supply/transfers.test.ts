import { describe, expect, it } from 'vitest';

import {
  CreateStockTransferBodySchema,
  ReceiveStockTransferBodySchema,
  StockTransferLineBodySchema,
  StockTransferViewSchema,
} from './transfers.js';

const id = '00000000-0000-4000-8000-000000000001';
const line = { itemId: id, fromLocationId: id, quantity: '1' };

describe('stock transfer contracts', () => {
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
