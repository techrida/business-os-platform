import { describe, expect, it } from 'vitest';

import {
  canTransitionStockSerial,
  ListStockSerialsQuerySchema,
  SerialNoSchema,
  STOCK_SERIAL_STATUSES,
  STOCK_SERIAL_TRANSITIONS,
  StockSerialViewSchema,
  type StockSerialStatus,
} from './serials.js';

// A literal copy of the map in plan/units/S24.md section 7: a change to the map must change this test too.
const EXPECTED: Record<StockSerialStatus, readonly StockSerialStatus[]> = {
  in_stock: [
    'in_stock',
    'quarantine',
    'reserved',
    'issued',
    'returned_to_vendor',
    'scrapped',
    'removed',
  ],
  reserved: ['in_stock', 'delivered'],
  delivered: ['quarantine'],
  issued: ['in_stock'],
  quarantine: ['quarantine', 'in_stock', 'returned_to_vendor', 'scrapped'],
  scrapped: [],
  returned_to_vendor: ['in_stock', 'quarantine'],
  removed: ['in_stock', 'quarantine'],
};

const PAIRS = STOCK_SERIAL_STATUSES.flatMap((from) =>
  STOCK_SERIAL_STATUSES.map((to) => [from, to, EXPECTED[from].includes(to)] as const),
);

describe('allows exactly the serial transitions of the table', () => {
  it('has the expected map', () => {
    expect(STOCK_SERIAL_TRANSITIONS).toEqual(EXPECTED);
    expect(PAIRS).toHaveLength(64);
  });

  it.each(PAIRS)('%s to %s is %s', (from, to, allowed) => {
    expect(canTransitionStockSerial(from, to)).toBe(allowed);
  });

  it('enters a new unit only into in_stock or quarantine', () => {
    expect(canTransitionStockSerial(null, 'in_stock')).toBe(true);
    expect(canTransitionStockSerial(null, 'quarantine')).toBe(true);
    for (const to of STOCK_SERIAL_STATUSES.filter((s) => s !== 'in_stock' && s !== 'quarantine')) {
      expect(canTransitionStockSerial(null, to), to).toBe(false);
    }
  });

  it('spot checks', () => {
    expect(canTransitionStockSerial('delivered', 'in_stock')).toBe(false);
    for (const to of STOCK_SERIAL_STATUSES) {
      expect(canTransitionStockSerial('scrapped', to), to).toBe(false);
    }
    expect(canTransitionStockSerial('reserved', 'delivered')).toBe(true);
  });
});

describe('parses serial numbers and the list queries', () => {
  it('parses serial numbers and the list queries', () => {
    expect(SerialNoSchema.parse('  SN-1 ')).toBe('SN-1');
    expect(SerialNoSchema.safeParse('').success).toBe(false);
    expect(SerialNoSchema.safeParse('x'.repeat(101)).success).toBe(false);
    expect(ListStockSerialsQuerySchema.safeParse({ status: ['lost'] }).success).toBe(false);
    expect(ListStockSerialsQuerySchema.safeParse({ warrantyEndsBy: '2026-12-31' }).success).toBe(
      true,
    );
    const view = {
      id: '0b9f6c1e-3f6a-4d33-9a57-3f0a3b1c2d4e',
      itemId: '1b9f6c1e-3f6a-4d33-9a57-3f0a3b1c2d4e',
      itemCode: 'LAP',
      itemName: 'Laptop',
      serialNo: 'SN-1',
      status: 'in_stock',
      warehouseCode: null,
      locationId: null,
      locationCode: null,
      batchNo: null,
      customerName: null,
      salesOrderNumber: null,
      projectName: null,
      vendorWarrantyUntil: null,
      customerWarrantyUntil: null,
      receiptId: null,
      receiptNumber: null,
      vendorId: null,
      vendorName: null,
      customerPartyId: null,
      salesOrderId: null,
      projectId: null,
      deliveryOrderId: null,
      deliveryOrderNumber: null,
      events: [],
    };
    expect(StockSerialViewSchema.safeParse(view).success).toBe(true);
    expect(StockSerialViewSchema.safeParse({ ...view, extra: 1 }).success).toBe(false);
  });
});
