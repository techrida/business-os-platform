import { describe, expect, it } from 'vitest';

import {
  ListStockMovementsQuerySchema,
  ListStockQuerySchema,
  StockMovementRowSchema,
} from './stock-reads.js';

const ID = '7f1c3f2e-2a4b-4c6d-8e9f-0a1b2c3d4e5f';

const movement = {
  id: ID,
  movementSeq: 1,
  occurredOn: '2026-12-06',
  createdAt: '2026-12-06T10:00:00.000Z',
  movementType: 'receipt',
  sourceType: 'receipt',
  sourceId: ID,
  sourceNumber: null,
  itemId: ID,
  itemCode: 'CAB',
  itemName: 'Cable',
  warehouseCode: 'W1',
  locationCode: 'MAIN',
  batchNo: null,
  quantity: '1.0000',
  createdByName: 'Staff',
} as const;

describe('stock read contracts', () => {
  it('parses the stock queries and refuses unknown keys', () => {
    const parsed = ListStockQuerySchema.parse({ warehouseId: [ID], onlyAvailable: 'true' });
    expect(parsed).toMatchObject({
      warehouseId: [ID],
      onlyAvailable: 'true',
      limit: 25,
      offset: 0,
    });
    expect(ListStockQuerySchema.safeParse({ extra: 1 }).success).toBe(false);

    expect(ListStockMovementsQuerySchema.safeParse({ movementType: ['moved'] }).success).toBe(
      false,
    );
    expect(ListStockMovementsQuerySchema.safeParse({ from: '2026-13-01' }).success).toBe(false);

    expect(StockMovementRowSchema.safeParse(movement).success).toBe(true);
    expect(StockMovementRowSchema.safeParse({ ...movement, quantity: '1.12345' }).success).toBe(
      false,
    );
  });
});
