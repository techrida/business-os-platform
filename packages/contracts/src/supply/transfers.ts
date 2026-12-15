// Stock transfer contracts (P7 unit S31; names/supply/api.md 3.15).
import { z } from 'zod';

import { limitOffset, multi, searchParam } from '../list-query.js';
import { QuantityString } from '../quotations.js';
import { CatalogItemTrackingSchema } from './catalogue.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const ver = { expectedVersion: z.number().int().min(1) };

export const STOCK_TRANSFER_STATUSES = ['draft', 'dispatched', 'received', 'cancelled'] as const;
export const StockTransferStatusSchema = z.enum(STOCK_TRANSFER_STATUSES);
export type StockTransferStatus = z.infer<typeof StockTransferStatusSchema>;

/** names/supply/tables.md 8.6. `draft` to `received` is the one-step dispatch inside one warehouse. */
export const STOCK_TRANSFER_TRANSITIONS: Readonly<
  Record<StockTransferStatus, readonly StockTransferStatus[]>
> = {
  draft: ['dispatched', 'received', 'cancelled'],
  dispatched: ['received'],
  received: [],
  cancelled: [],
};
export function canTransitionStockTransfer(
  from: StockTransferStatus,
  to: StockTransferStatus,
): boolean {
  void from;
  void to;
  throw new Error('not implemented');
}

export const StockTransferLineBodySchema = z.strictObject({
  itemId: z.guid(),
  fromLocationId: z.guid(),
  toLocationId: z.guid().optional(),
  batchId: z.guid().optional(),
  quantity: QuantityString,
  serialIds: z.array(z.guid()).max(1000).optional(),
});
export type StockTransferLineBody = z.infer<typeof StockTransferLineBodySchema>;

export const CreateStockTransferBodySchema = z.strictObject({
  fromWarehouseId: z.guid(),
  toWarehouseId: z.guid(),
  note: text(500).optional(),
  lines: z.array(StockTransferLineBodySchema).min(1).max(200),
});
export type CreateStockTransferBody = z.infer<typeof CreateStockTransferBodySchema>;

export const UpdateStockTransferBodySchema = z.strictObject({
  fromWarehouseId: z.guid().optional(),
  toWarehouseId: z.guid().optional(),
  note: text(500).nullable().optional(),
  lines: z.array(StockTransferLineBodySchema).min(1).max(200).optional(),
  ...ver,
});
export type UpdateStockTransferBody = z.infer<typeof UpdateStockTransferBodySchema>;

export const DispatchStockTransferBodySchema = z.strictObject({
  dispatchedOn: z.iso.date(),
  ...ver,
});
export type DispatchStockTransferBody = z.infer<typeof DispatchStockTransferBodySchema>;

export const ReceiveStockTransferBodySchema = z.strictObject({
  receivedOn: z.iso.date(),
  lines: z
    .array(z.strictObject({ lineId: z.guid(), toLocationId: z.guid() }))
    .min(1)
    .max(200),
  ...ver,
});
export type ReceiveStockTransferBody = z.infer<typeof ReceiveStockTransferBodySchema>;

export const StockTransferVersionBodySchema = z.strictObject({ ...ver });
export type StockTransferVersionBody = z.infer<typeof StockTransferVersionBodySchema>;

export const ListStockTransfersQuerySchema = z.strictObject({
  q: searchParam,
  status: multi(StockTransferStatusSchema),
  warehouseId: multi(z.guid()),
  ...limitOffset(),
});
export type ListStockTransfersQuery = z.infer<typeof ListStockTransfersQuerySchema>;

export const StockTransferListItemSchema = z.strictObject({
  id: z.guid(),
  number: z.string().nullable(),
  fromWarehouseCode: z.string(),
  toWarehouseCode: z.string(),
  status: StockTransferStatusSchema,
  dispatchedOn: z.iso.date().nullable(),
  receivedOn: z.iso.date().nullable(),
  lineCount: z.number().int(),
});
export type StockTransferListItem = z.infer<typeof StockTransferListItemSchema>;

export const StockTransferLineViewSchema = z.strictObject({
  id: z.guid(),
  lineNo: z.number().int(),
  itemId: z.guid(),
  itemCode: z.string(),
  itemName: z.string(),
  tracking: CatalogItemTrackingSchema,
  unitCode: z.string(),
  fromLocationId: z.guid(),
  fromLocationCode: z.string(),
  toLocationId: z.guid().nullable(),
  toLocationCode: z.string().nullable(),
  batchId: z.guid().nullable(),
  batchNo: z.string().nullable(),
  quantity: QuantityString,
  serials: z.array(z.strictObject({ id: z.guid(), serialNo: z.string() })),
});
export type StockTransferLineView = z.infer<typeof StockTransferLineViewSchema>;

export const StockTransferViewSchema = z.strictObject({
  id: z.guid(),
  number: z.string().nullable(),
  fromWarehouseCode: z.string(),
  toWarehouseCode: z.string(),
  status: StockTransferStatusSchema,
  dispatchedOn: z.iso.date().nullable(),
  receivedOn: z.iso.date().nullable(),
  fromWarehouseId: z.guid(),
  toWarehouseId: z.guid(),
  note: z.string().nullable(),
  version: z.number().int(),
  lines: z.array(StockTransferLineViewSchema),
  can: z.strictObject({
    edit: z.boolean(),
    dispatch: z.boolean(),
    receive: z.boolean(),
    cancel: z.boolean(),
  }),
});
export type StockTransferView = z.infer<typeof StockTransferViewSchema>;
