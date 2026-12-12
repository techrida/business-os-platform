// Serial and batch register contracts (P7 unit S24).
import { z } from 'zod';

import { limitOffset, multi, searchParam } from '../list-query.js';
import { NonNegativeDecimalString } from '../quotations.js';
import { StockQuantityString } from './stock.js';

export const STOCK_SERIAL_STATUSES = [
  'in_stock',
  'reserved',
  'delivered',
  'issued',
  'quarantine',
  'scrapped',
  'returned_to_vendor',
  'removed',
] as const;
export const StockSerialStatusSchema = z.enum(STOCK_SERIAL_STATUSES);
export type StockSerialStatus = z.infer<typeof StockSerialStatusSchema>;

/** The statuses a unit may take when it first comes in, or comes back as a new record (no row, `removed`, `returned_to_vendor`). */
export const STOCK_SERIAL_ENTRY_STATUSES = [
  'in_stock',
  'quarantine',
] as const satisfies readonly StockSerialStatus[];

export const STOCK_SERIAL_TRANSITIONS: Readonly<
  Record<StockSerialStatus, readonly StockSerialStatus[]>
> = {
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
export function canTransitionStockSerial(
  from: StockSerialStatus | null,
  to: StockSerialStatus,
): boolean {
  if (from === null) return (STOCK_SERIAL_ENTRY_STATUSES as readonly string[]).includes(to);
  return STOCK_SERIAL_TRANSITIONS[from].includes(to);
}

export const SerialNoSchema = z.string().trim().min(1).max(100);

export const ListStockSerialsQuerySchema = z.strictObject({
  q: searchParam,
  itemId: z.guid().optional(),
  status: multi(StockSerialStatusSchema),
  warehouseId: multi(z.guid()),
  locationId: z.guid().optional(),
  customerPartyId: z.guid().optional(),
  salesOrderId: z.guid().optional(),
  projectId: z.guid().optional(),
  /** (S24) A warranty (customer, else vendor) ends between today and this date. */
  warrantyEndsBy: z.iso.date().optional(),
  ...limitOffset(),
});
export type ListStockSerialsQuery = z.infer<typeof ListStockSerialsQuerySchema>;

export const StockSerialListItemSchema = z.strictObject({
  id: z.guid(),
  itemId: z.guid(),
  itemCode: z.string(),
  itemName: z.string(),
  serialNo: z.string(),
  status: StockSerialStatusSchema,
  warehouseCode: z.string().nullable(),
  locationId: z.guid().nullable(),
  locationCode: z.string().nullable(),
  batchNo: z.string().nullable(),
  customerName: z.string().nullable(),
  salesOrderNumber: z.string().nullable(),
  projectName: z.string().nullable(),
  vendorWarrantyUntil: z.iso.date().nullable(),
  customerWarrantyUntil: z.iso.date().nullable(),
  /** (S24) Left out without inventory.cost.read. */
  costNpr: NonNegativeDecimalString.optional(),
});
export type StockSerialListItem = z.infer<typeof StockSerialListItemSchema>;

export const StockSerialEventSchema = z.strictObject({
  id: z.guid(),
  fromStatus: StockSerialStatusSchema.nullable(),
  toStatus: StockSerialStatusSchema,
  documentType: z.string(),
  documentId: z.guid(),
  documentNumber: z.string().nullable(),
  changedAt: z.string(),
  changedByName: z.string(),
});
export type StockSerialEvent = z.infer<typeof StockSerialEventSchema>;

export const StockSerialViewSchema = StockSerialListItemSchema.extend({
  receiptId: z.guid().nullable(),
  receiptNumber: z.string().nullable(),
  vendorId: z.guid().nullable(),
  vendorName: z.string().nullable(),
  customerPartyId: z.guid().nullable(),
  salesOrderId: z.guid().nullable(),
  projectId: z.guid().nullable(),
  deliveryOrderId: z.guid().nullable(),
  deliveryOrderNumber: z.string().nullable(),
  events: z.array(StockSerialEventSchema),
});
export type StockSerialView = z.infer<typeof StockSerialViewSchema>;

export const ListStockBatchesQuerySchema = z.strictObject({
  q: searchParam,
  itemId: z.guid().optional(),
  expiringBefore: z.iso.date().optional(),
  ...limitOffset(),
});
export type ListStockBatchesQuery = z.infer<typeof ListStockBatchesQuerySchema>;

export const StockBatchListItemSchema = z.strictObject({
  id: z.guid(),
  itemId: z.guid(),
  itemCode: z.string(),
  itemName: z.string(),
  batchNo: z.string(),
  expiryOn: z.iso.date().nullable(),
  manufacturedOn: z.iso.date().nullable(),
  vendorName: z.string().nullable(),
  quantity: StockQuantityString,
});
export type StockBatchListItem = z.infer<typeof StockBatchListItemSchema>;
