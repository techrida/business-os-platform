// Item and opening stock CSV import contracts (P7 unit S38; names/supply/api.md 3.18). Copies of party-imports.ts.
import { z } from 'zod';

import { limitOffset, multi } from '../list-query.js';

const text = (max: number) => z.string().trim().min(1).max(max);

export const STOCK_IMPORT_KINDS = ['items', 'opening_stock'] as const;
export const StockImportKindSchema = z.enum(STOCK_IMPORT_KINDS);
export type StockImportKind = z.infer<typeof StockImportKindSchema>;

export const STOCK_IMPORT_STATUSES = ['previewed', 'committed', 'discarded'] as const;
export const StockImportStatusSchema = z.enum(STOCK_IMPORT_STATUSES);
export type StockImportStatus = z.infer<typeof StockImportStatusSchema>;

export const STOCK_IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const STOCK_IMPORT_MAX_ROWS = 2000;

export const ITEM_IMPORT_COLUMNS = [
  'code',
  'name',
  'item_type',
  'tracking',
  'unit',
  'category_code',
  'hs_code',
  'brand',
  'model',
  'warranty_months',
  'sale_price',
  'sale_currency',
  'standard_cost',
] as const;
export const OPENING_STOCK_IMPORT_COLUMNS = [
  'item_code',
  'location_code',
  'batch_no',
  'expiry_on',
  'serial_no',
  'quantity',
  'unit_value_npr',
  'opening_case',
] as const;

/** Columns the header must hold; the others may be left out of the file. */
export const ITEM_IMPORT_REQUIRED = [
  'code',
  'name',
  'item_type',
  'unit',
] as const satisfies readonly (typeof ITEM_IMPORT_COLUMNS)[number][];
export const OPENING_STOCK_IMPORT_REQUIRED = [
  'item_code',
  'location_code',
  'unit_value_npr',
] as const satisfies readonly (typeof OPENING_STOCK_IMPORT_COLUMNS)[number][];

export const STOCK_IMPORT_ROW_STATUSES = ['valid', 'duplicate', 'error', 'created'] as const;
export const StockImportRowStatusSchema = z.enum(STOCK_IMPORT_ROW_STATUSES);
export type StockImportRowStatus = z.infer<typeof StockImportRowStatusSchema>;

export const StockImportRowSchema = z.strictObject({
  line: z.number().int(),
  status: StockImportRowStatusSchema,
  issues: z.array(z.strictObject({ column: z.string(), message: z.string() })),
  values: z.record(z.string(), z.string()),
  recordId: z.guid().nullable(),
});
export type StockImportRow = z.infer<typeof StockImportRowSchema>;

export const StockImportBatchSchema = z.strictObject({
  id: z.guid(),
  kind: StockImportKindSchema,
  status: StockImportStatusSchema,
  fileName: z.string(),
  rowCount: z.number().int(),
  validCount: z.number().int(),
  createdCount: z.number().int(),
  duplicateCount: z.number().int(),
  errorCount: z.number().int(),
  warehouseId: z.guid().nullable(),
  adjustmentId: z.guid().nullable(),
  createdByName: z.string(),
  createdAt: z.string(),
  committedAt: z.string().nullable(),
});
export type StockImportBatch = z.infer<typeof StockImportBatchSchema>;

export const StockImportDetailSchema = StockImportBatchSchema.extend({
  rows: z.array(StockImportRowSchema),
});
export type StockImportDetail = z.infer<typeof StockImportDetailSchema>;

export const PreviewStockImportQuerySchema = z.strictObject({ fileName: text(255) });
export const PreviewOpeningStockImportQuerySchema = z.strictObject({
  fileName: text(255),
  warehouseId: z.guid(),
});
export const ListStockImportsQuerySchema = z.strictObject({
  kind: multi(StockImportKindSchema),
  ...limitOffset(),
});
export type ListStockImportsQuery = z.infer<typeof ListStockImportsQuerySchema>;
