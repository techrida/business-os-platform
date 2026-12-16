// Contract test of the inventory reports and the Store desk (P7 unit S37).
// Run: pnpm --filter @bos/contracts exec vitest run src/supply/inventory-reports.test.ts
import { describe, expect, it } from 'vitest';

import {
  InventoryReportExportQuerySchema,
  InventoryReportNameSchema,
  InventoryReportQuerySchema,
  StoreDeskViewSchema,
} from './inventory-reports.js';

const desk = {
  receiptsToConfirm: 1,
  deliveriesToDispatchToday: 2,
  deliveriesHeld: 3,
  itemsBelowReorder: 4,
  countsDue: 5,
};

describe('inventory report contracts (P7 S37)', () => {
  it('parses report queries and the desk', () => {
    const warehouseId = '00000000-0000-4000-8000-000000000001';
    const categoryId = '00000000-0000-4000-8000-000000000002';
    const itemId = '00000000-0000-4000-8000-000000000003';

    expect(
      InventoryReportQuerySchema.parse({
        asOf: '2026-11-12',
        warehouseId,
        categoryId: [categoryId],
        itemId,
        withinDays: '30',
      }),
    ).toEqual({
      asOf: '2026-11-12',
      warehouseId: [warehouseId],
      categoryId: [categoryId],
      itemId,
      withinDays: 30,
      limit: 25,
      offset: 0,
    });
    expect(InventoryReportQuerySchema.safeParse({ withinDays: '731' }).success).toBe(false);
    expect(InventoryReportQuerySchema.safeParse({ asOf: '2026-13-01' }).success).toBe(false);
    expect(InventoryReportExportQuerySchema.safeParse({ limit: '25' }).success).toBe(false);
    expect(InventoryReportNameSchema.safeParse('stock').success).toBe(false);
    expect(InventoryReportNameSchema.safeParse('warranty').success).toBe(true);
    expect(StoreDeskViewSchema.safeParse(desk).success).toBe(true);
    expect(StoreDeskViewSchema.safeParse({ ...desk, extra: 1 }).success).toBe(false);
  });
});
