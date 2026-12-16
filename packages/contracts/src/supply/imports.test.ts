import { describe, expect, it } from 'vitest';

import {
  ITEM_IMPORT_COLUMNS,
  ITEM_IMPORT_REQUIRED,
  OPENING_STOCK_IMPORT_COLUMNS,
  OPENING_STOCK_IMPORT_REQUIRED,
  PreviewOpeningStockImportQuerySchema,
  StockImportDetailSchema,
} from './imports.js';

describe('stock import contracts', () => {
  it('lists the columns and parses a detail', () => {
    expect(ITEM_IMPORT_COLUMNS).toHaveLength(13);
    expect(OPENING_STOCK_IMPORT_COLUMNS).toHaveLength(8);
    for (const column of ITEM_IMPORT_REQUIRED) expect(ITEM_IMPORT_COLUMNS).toContain(column);
    for (const column of OPENING_STOCK_IMPORT_REQUIRED)
      expect(OPENING_STOCK_IMPORT_COLUMNS).toContain(column);

    const detail = {
      id: '00000000-0000-4000-8000-000000000001',
      kind: 'items',
      status: 'previewed',
      fileName: 'items.csv',
      rowCount: 1,
      validCount: 1,
      createdCount: 0,
      duplicateCount: 0,
      errorCount: 0,
      warehouseId: null,
      adjustmentId: null,
      createdByName: 'Kuu',
      createdAt: '2026-12-16T00:00:00.000Z',
      committedAt: null,
      rows: [
        {
          line: 2,
          status: 'valid',
          issues: [],
          values: { code: 'CAB-01' },
          recordId: null,
        },
      ],
    };

    expect(StockImportDetailSchema.parse(detail)).toEqual(detail);
    expect(StockImportDetailSchema.safeParse({ ...detail, status: 'expired' }).success).toBe(false);
    expect(
      PreviewOpeningStockImportQuerySchema.safeParse({ fileName: 'opening.csv' }).success,
    ).toBe(false);
  });
});
