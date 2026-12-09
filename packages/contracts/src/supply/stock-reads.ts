// Stock reads (P7 unit S23): the on-hand list, the movement list and one item's availability.
import { z } from 'zod';

import { limitOffset, multi, searchParam } from '../list-query.js';
import { DecimalString } from '../money.js';
import { NonNegativeDecimalString } from '../quotations.js';
import { CatalogItemTrackingSchema } from './catalogue.js';
import {
  SignedQuantityString,
  StockMovementSourceTypeSchema,
  StockMovementTypeSchema,
  StockQuantityString,
} from './stock.js';
import { WarehouseLocationKindSchema } from './warehouses.js';

export const ListStockQuerySchema = z.strictObject({
  q: searchParam,
  itemId: z.guid().optional(),
  warehouseId: multi(z.guid()),
  locationId: multi(z.guid()),
  categoryId: multi(z.guid()),
  onlyAvailable: z.enum(['true', 'false']).optional(),
  ...limitOffset(),
});
export type ListStockQuery = z.infer<typeof ListStockQuerySchema>;

export const StockRowSchema = z.strictObject({
  itemId: z.guid(),
  itemCode: z.string(),
  itemName: z.string(),
  unitCode: z.string(),
  tracking: CatalogItemTrackingSchema,
  warehouseId: z.guid(),
  warehouseCode: z.string(),
  locationId: z.guid(),
  locationCode: z.string(),
  locationKind: WarehouseLocationKindSchema,
  batchId: z.guid().nullable(),
  batchNo: z.string().nullable(),
  expiryOn: z.iso.date().nullable(),
  quantity: StockQuantityString,
  reserved: StockQuantityString,
  available: StockQuantityString,
  valueNpr: NonNegativeDecimalString.optional(),
});
export type StockRow = z.infer<typeof StockRowSchema>;

export const ListStockMovementsQuerySchema = z.strictObject({
  itemId: z.guid().optional(),
  warehouseId: multi(z.guid()),
  locationId: z.guid().optional(),
  movementType: multi(StockMovementTypeSchema),
  sourceType: multi(StockMovementSourceTypeSchema),
  sourceId: z.guid().optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  ...limitOffset(),
});
export type ListStockMovementsQuery = z.infer<typeof ListStockMovementsQuerySchema>;

export const StockMovementRowSchema = z.strictObject({
  id: z.guid(),
  movementSeq: z.number().int(),
  occurredOn: z.iso.date(),
  createdAt: z.string(),
  movementType: StockMovementTypeSchema,
  sourceType: StockMovementSourceTypeSchema,
  sourceId: z.guid(),
  sourceNumber: z.string().nullable(),
  itemId: z.guid(),
  itemCode: z.string(),
  itemName: z.string(),
  warehouseCode: z.string().nullable(),
  locationCode: z.string().nullable(),
  batchNo: z.string().nullable(),
  quantity: SignedQuantityString,
  runningQuantity: StockQuantityString.optional(),
  valueNpr: DecimalString.optional(),
  createdByName: z.string(),
});
export type StockMovementRow = z.infer<typeof StockMovementRowSchema>;

export const ItemAvailabilityRowSchema = z.strictObject({
  warehouseId: z.guid(),
  warehouseCode: z.string(),
  warehouseName: z.string(),
  onHand: StockQuantityString,
  reserved: StockQuantityString,
  available: StockQuantityString,
  onOrder: StockQuantityString,
});
export type ItemAvailabilityRow = z.infer<typeof ItemAvailabilityRowSchema>;

export const ItemAvailabilityViewSchema = z.strictObject({
  itemId: z.guid(),
  warehouses: z.array(ItemAvailabilityRowSchema),
  totals: z.strictObject({
    onHand: StockQuantityString,
    reserved: StockQuantityString,
    available: StockQuantityString,
    onOrder: StockQuantityString,
  }),
});
export type ItemAvailabilityView = z.infer<typeof ItemAvailabilityViewSchema>;
