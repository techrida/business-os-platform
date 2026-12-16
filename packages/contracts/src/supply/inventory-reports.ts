// Inventory reports and the Store desk (unit S37). The table itself is SupplyReportTable (report-table.ts).
import { z } from 'zod';

import { limitOffset, multi } from '../list-query.js';

/** Route names of the nine reports, in hub order (names/supply/keys.md 12.2). */
export const INVENTORY_REPORT_NAMES = [
  'valuation',
  'movements',
  'serials',
  'batches',
  'deliveries',
  'returns',
  'warranty',
  'counts',
  'reorder',
] as const;
export const InventoryReportNameSchema = z.enum(INVENTORY_REPORT_NAMES);
export type InventoryReportName = z.infer<typeof InventoryReportNameSchema>;

const filterFields = {
  /** Valuation only; today when left out. */
  asOf: z.iso.date().optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  warehouseId: multi(z.guid()),
  categoryId: multi(z.guid()),
  itemId: z.guid().optional(),
  /** Warranty only; 90 when left out. */
  withinDays: z.coerce.number().int().min(1).max(730).optional(),
};

/** One page of a report. A filter a report does not use is ignored. */
export const InventoryReportQuerySchema = z.strictObject({ ...filterFields, ...limitOffset() });
export type InventoryReportQuery = z.infer<typeof InventoryReportQuerySchema>;

/** The CSV export: the same filters, every row. */
export const InventoryReportExportQuerySchema = z.strictObject(filterFields);
export type InventoryReportExportQuery = z.infer<typeof InventoryReportExportQuerySchema>;

/** The five counts of the Store desk card. */
export const StoreDeskViewSchema = z.strictObject({
  receiptsToConfirm: z.number().int(),
  deliveriesToDispatchToday: z.number().int(),
  deliveriesHeld: z.number().int(),
  itemsBelowReorder: z.number().int(),
  countsDue: z.number().int(),
});
export type StoreDeskView = z.infer<typeof StoreDeskViewSchema>;
