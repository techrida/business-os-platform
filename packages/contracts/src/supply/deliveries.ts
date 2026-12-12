// Delivery order contracts (P7 unit S28; names/supply/api.md 3.14). S29 adds dispatch.ts for its own bodies.
import { z } from 'zod';

import { PrintAddressSchema } from '../addresses.js';
import { limitOffset, multi, searchParam } from '../list-query.js';
import { NonNegativeDecimalString, QuantityString } from '../quotations.js';
import { CatalogItemTrackingSchema } from './catalogue.js';
import { StockQuantityString } from './stock.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const ver = { expectedVersion: z.number().int().min(1) };

export const DELIVERY_ORDER_STATUSES = [
  'draft',
  'reserved',
  'dispatched',
  'delivered',
  'cancelled',
] as const;
export const DeliveryOrderStatusSchema = z.enum(DELIVERY_ORDER_STATUSES);
export type DeliveryOrderStatus = z.infer<typeof DeliveryOrderStatusSchema>;

export const DELIVERY_HOLD_STATES = [
  'advance_paid',
  'override',
  'no_advance',
  'credit_terms',
] as const;
export const DeliveryHoldStateSchema = z.enum(DELIVERY_HOLD_STATES);
export type DeliveryHoldState = z.infer<typeof DeliveryHoldStateSchema>;

/** names/supply/tables.md 8.2. A return (S34) opens a new document and does not change the delivery order's status. */
export const DELIVERY_ORDER_TRANSITIONS: Readonly<
  Record<DeliveryOrderStatus, readonly DeliveryOrderStatus[]>
> = {
  draft: ['reserved', 'cancelled'],
  reserved: ['draft', 'cancelled', 'dispatched'],
  dispatched: ['delivered'],
  delivered: [],
  cancelled: [],
};
export function canTransitionDeliveryOrder(
  from: DeliveryOrderStatus,
  to: DeliveryOrderStatus,
): boolean {
  return DELIVERY_ORDER_TRANSITIONS[from].includes(to);
}

export const DeliveryOrderLineBodySchema = z.strictObject({
  salesOrderLineId: z.guid(),
  itemId: z.guid(),
  quantity: QuantityString,
});
export type DeliveryOrderLineBody = z.infer<typeof DeliveryOrderLineBodySchema>;

export const CreateDeliveryOrderBodySchema = z.strictObject({
  salesOrderId: z.guid(),
  warehouseId: z.guid(),
  plannedOn: z.iso.date().optional(),
  shipTo: PrintAddressSchema.optional(),
  contactName: text(120).optional(),
  contactPhone: text(40).optional(),
  lines: z.array(DeliveryOrderLineBodySchema).min(1).max(200),
});
export type CreateDeliveryOrderBody = z.infer<typeof CreateDeliveryOrderBodySchema>;

export const UpdateDeliveryOrderBodySchema = z.strictObject({
  warehouseId: z.guid().optional(),
  plannedOn: z.iso.date().nullable().optional(),
  shipTo: PrintAddressSchema.optional(),
  contactName: text(120).nullable().optional(),
  contactPhone: text(40).nullable().optional(),
  lines: z.array(DeliveryOrderLineBodySchema).min(1).max(200).optional(),
  ...ver,
});
export type UpdateDeliveryOrderBody = z.infer<typeof UpdateDeliveryOrderBodySchema>;

export const ReserveDeliveryOrderLineBodySchema = z.strictObject({
  lineId: z.guid(),
  locationId: z.guid(),
  batchId: z.guid().optional(),
  serialIds: z.array(z.guid()).max(1000).optional(),
});
export type ReserveDeliveryOrderLineBody = z.infer<typeof ReserveDeliveryOrderLineBodySchema>;

export const ReserveDeliveryOrderBodySchema = z.strictObject({
  lines: z.array(ReserveDeliveryOrderLineBodySchema).min(1).max(200),
  ...ver,
});
export type ReserveDeliveryOrderBody = z.infer<typeof ReserveDeliveryOrderBodySchema>;

export const DeliveryOrderVersionBodySchema = z.strictObject({ ...ver });
export type DeliveryOrderVersionBody = z.infer<typeof DeliveryOrderVersionBodySchema>;

export const CancelDeliveryOrderBodySchema = z.strictObject({ reason: text(500), ...ver });
export type CancelDeliveryOrderBody = z.infer<typeof CancelDeliveryOrderBodySchema>;

export const ListDeliveryOrdersQuerySchema = z.strictObject({
  q: searchParam,
  status: multi(DeliveryOrderStatusSchema),
  salesOrderId: z.guid().optional(),
  warehouseId: multi(z.guid()),
  plannedOn: z.iso.date().optional(),
  ...limitOffset(),
});
export type ListDeliveryOrdersQuery = z.infer<typeof ListDeliveryOrdersQuerySchema>;

export const DeliveryOrderListItemSchema = z.strictObject({
  id: z.guid(),
  number: z.string().nullable(),
  salesOrderId: z.guid(),
  salesOrderNumber: z.string(),
  customerName: z.string(),
  warehouseCode: z.string(),
  plannedOn: z.iso.date().nullable(),
  status: DeliveryOrderStatusSchema,
  lineCount: z.number().int(),
  dispatchedAt: z.string().nullable(),
});
export type DeliveryOrderListItem = z.infer<typeof DeliveryOrderListItemSchema>;

export const DeliveryOrderLineViewSchema = z.strictObject({
  id: z.guid(),
  lineNo: z.number().int(),
  salesOrderLineId: z.guid(),
  description: z.string(),
  itemId: z.guid(),
  itemCode: z.string(),
  itemName: z.string(),
  tracking: CatalogItemTrackingSchema,
  unitCode: z.string(),
  quantity: QuantityString,
  orderedQuantity: QuantityString,
  undeliveredQuantity: StockQuantityString,
  locationId: z.guid().nullable(),
  locationCode: z.string().nullable(),
  batchId: z.guid().nullable(),
  batchNo: z.string().nullable(),
  serials: z.array(z.strictObject({ id: z.guid(), serialNo: z.string() })),
  costNpr: NonNegativeDecimalString.nullable().optional(),
  warrantyMonths: z.number().int().nullable(),
});
export type DeliveryOrderLineView = z.infer<typeof DeliveryOrderLineViewSchema>;

export const DeliveryOrderViewSchema = DeliveryOrderListItemSchema.omit({
  lineCount: true,
}).extend({
  customerPartyId: z.guid(),
  projectId: z.guid().nullable(),
  warehouseId: z.guid(),
  shipTo: PrintAddressSchema,
  contactName: z.string().nullable(),
  contactPhone: z.string().nullable(),
  holdState: DeliveryHoldStateSchema.nullable(),
  dispatchedOn: z.iso.date().nullable(),
  carrierNote: z.string().nullable(),
  acknowledgedAt: z.string().nullable(),
  receivedByName: z.string().nullable(),
  ackDocumentId: z.guid().nullable(),
  cancelledAt: z.string().nullable(),
  cancelReason: z.string().nullable(),
  version: z.number().int(),
  note: z.strictObject({ status: z.enum(['none', 'pending', 'ready', 'failed']) }),
  lines: z.array(DeliveryOrderLineViewSchema),
  can: z.strictObject({
    edit: z.boolean(),
    reserve: z.boolean(),
    release: z.boolean(),
    cancel: z.boolean(),
    dispatch: z.boolean(),
    acknowledge: z.boolean(),
    openReturn: z.boolean(),
  }),
});
export type DeliveryOrderView = z.infer<typeof DeliveryOrderViewSchema>;

/** The order a new delivery order is planned from: give exactly one of the two. */
export const DeliveryPlanQuerySchema = z
  .strictObject({
    salesOrderId: z.guid().optional(),
    salesOrderNumber: text(40).optional(),
  })
  .refine((q) => (q.salesOrderId === undefined) !== (q.salesOrderNumber === undefined), {
    message: 'Give a sales order id or a sales order number',
  });
export type DeliveryPlanQuery = z.infer<typeof DeliveryPlanQuerySchema>;

export const DeliveryPlanLineSchema = z.strictObject({
  salesOrderLineId: z.guid(),
  lineNo: z.number().int(),
  description: z.string(),
  catalogItemId: z.guid().nullable(),
  supplyKind: z.enum(['goods', 'service']).nullable(),
  uom: z.string(),
  orderedQuantity: QuantityString,
  plannedQuantity: StockQuantityString,
  dispatchedQuantity: StockQuantityString,
  remainingQuantity: StockQuantityString,
});
export type DeliveryPlanLine = z.infer<typeof DeliveryPlanLineSchema>;

export const DeliveryPlanViewSchema = z.strictObject({
  salesOrderId: z.guid(),
  salesOrderNumber: z.string().nullable(),
  salesOrderStatus: z.enum(['draft', 'confirmed', 'completed', 'cancelled']),
  customerName: z.string(),
  shipTo: PrintAddressSchema,
  lines: z.array(DeliveryPlanLineSchema),
});
export type DeliveryPlanView = z.infer<typeof DeliveryPlanViewSchema>;
