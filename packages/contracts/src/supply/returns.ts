// Customer and vendor return contracts (P7 unit S34; names/supply/api.md 3.17). S35 adds vendor-returns.ts.
import { z } from 'zod';

import { limitOffset, multi, searchParam } from '../list-query.js';
import { NonNegativeDecimalString, QuantityString } from '../quotations.js';
import { CatalogItemTrackingSchema } from './catalogue.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const ver = { expectedVersion: z.number().int().min(1) };

export const STOCK_RETURN_KINDS = ['customer', 'vendor'] as const;
export const StockReturnKindSchema = z.enum(STOCK_RETURN_KINDS);
export type StockReturnKind = z.infer<typeof StockReturnKindSchema>;

export const CUSTOMER_RETURN_STATUSES = [
  'draft',
  'authorised',
  'received',
  'closed',
  'cancelled',
] as const;
export type CustomerReturnStatus = (typeof CUSTOMER_RETURN_STATUSES)[number];
export const VENDOR_RETURN_STATUSES = ['draft', 'dispatched', 'settled', 'cancelled'] as const;
export const STOCK_RETURN_STATUSES = [
  'draft',
  'authorised',
  'received',
  'closed',
  'dispatched',
  'settled',
  'cancelled',
] as const;
export const StockReturnStatusSchema = z.enum(STOCK_RETURN_STATUSES);
export type StockReturnStatus = z.infer<typeof StockReturnStatusSchema>;

export const STOCK_RETURN_DISPOSITIONS = ['restock', 'scrap', 'return_to_vendor'] as const;
export const StockReturnDispositionSchema = z.enum(STOCK_RETURN_DISPOSITIONS);
export type StockReturnDisposition = z.infer<typeof StockReturnDispositionSchema>;

/** names/supply/tables.md 8.5, customer rows. */
export const CUSTOMER_RETURN_TRANSITIONS: Readonly<
  Record<CustomerReturnStatus, readonly CustomerReturnStatus[]>
> = {
  draft: ['authorised', 'cancelled'],
  authorised: ['received', 'cancelled'],
  received: ['closed'],
  closed: [],
  cancelled: [],
};
export function canTransitionCustomerReturn(
  from: CustomerReturnStatus,
  to: CustomerReturnStatus,
): boolean {
  return CUSTOMER_RETURN_TRANSITIONS[from].includes(to);
}

export const CustomerReturnLineBodySchema = z.strictObject({
  deliveryOrderLineId: z.guid(),
  quantity: QuantityString,
  serialIds: z.array(z.guid()).max(1000).optional(),
});
export type CustomerReturnLineBody = z.infer<typeof CustomerReturnLineBodySchema>;

export const CreateCustomerReturnBodySchema = z.strictObject({
  deliveryOrderId: z.guid(),
  reason: text(1000),
  lines: z.array(CustomerReturnLineBodySchema).min(1).max(200),
});
export type CreateCustomerReturnBody = z.infer<typeof CreateCustomerReturnBodySchema>;

export const StockReturnVersionBodySchema = z.strictObject({ ...ver });
export type StockReturnVersionBody = z.infer<typeof StockReturnVersionBodySchema>;

export const CancelStockReturnBodySchema = z.strictObject({ reason: text(500), ...ver });
export type CancelStockReturnBody = z.infer<typeof CancelStockReturnBodySchema>;

export const ReceiveCustomerReturnBodySchema = z.strictObject({ receivedOn: z.iso.date(), ...ver });
export type ReceiveCustomerReturnBody = z.infer<typeof ReceiveCustomerReturnBodySchema>;

export const DisposeStockReturnLineBodySchema = z.strictObject({
  disposition: StockReturnDispositionSchema,
  toLocationId: z.guid().optional(),
  ...ver,
});
export type DisposeStockReturnLineBody = z.infer<typeof DisposeStockReturnLineBodySchema>;

export const LinkStockReturnCreditBodySchema = z.strictObject({
  creditDocumentId: z.guid(),
  ...ver,
});
export type LinkStockReturnCreditBody = z.infer<typeof LinkStockReturnCreditBodySchema>;

export const ListStockReturnsQuerySchema = z.strictObject({
  q: searchParam,
  kind: multi(StockReturnKindSchema),
  status: multi(StockReturnStatusSchema),
  deliveryOrderId: z.guid().optional(),
  purchaseOrderId: z.guid().optional(),
  ...limitOffset(),
});
export type ListStockReturnsQuery = z.infer<typeof ListStockReturnsQuerySchema>;

export const StockReturnListItemSchema = z.strictObject({
  id: z.guid(),
  number: z.string().nullable(),
  kind: StockReturnKindSchema,
  partyId: z.guid(),
  partyName: z.string(),
  sourceNumber: z.string(),
  status: StockReturnStatusSchema,
  reason: z.string(),
  createdAt: z.string(),
  lineCount: z.number().int(),
});
export type StockReturnListItem = z.infer<typeof StockReturnListItemSchema>;

export const StockReturnLineViewSchema = z.strictObject({
  id: z.guid(),
  lineNo: z.number().int(),
  deliveryOrderLineId: z.guid().nullable(),
  receiptLineId: z.guid().nullable(),
  itemId: z.guid(),
  itemCode: z.string(),
  itemName: z.string(),
  tracking: CatalogItemTrackingSchema,
  unitCode: z.string(),
  quantity: QuantityString,
  locationId: z.guid().nullable(),
  locationCode: z.string().nullable(),
  batchNo: z.string().nullable(),
  disposition: StockReturnDispositionSchema.nullable(),
  dispositionDocumentId: z.guid().nullable(),
  valueNpr: NonNegativeDecimalString.nullable().optional(),
  billedValueNpr: NonNegativeDecimalString.nullable().optional(),
  unbilledValueNpr: NonNegativeDecimalString.nullable().optional(),
  serials: z.array(z.strictObject({ id: z.guid(), serialNo: z.string() })),
});
export type StockReturnLineView = z.infer<typeof StockReturnLineViewSchema>;

export const StockReturnViewSchema = z.strictObject({
  id: z.guid(),
  number: z.string().nullable(),
  kind: StockReturnKindSchema,
  partyId: z.guid(),
  partyName: z.string(),
  sourceNumber: z.string(),
  status: StockReturnStatusSchema,
  reason: z.string(),
  createdAt: z.string(),
  deliveryOrderId: z.guid().nullable(),
  purchaseOrderId: z.guid().nullable(),
  warehouseId: z.guid(),
  creditDocumentId: z.guid().nullable(),
  creditPending: z.boolean(),
  replacementReceiptId: z.guid().nullable(),
  receivedOn: z.iso.date().nullable(),
  dispatchedOn: z.iso.date().nullable(),
  cancelReason: z.string().nullable(),
  version: z.number().int(),
  lines: z.array(StockReturnLineViewSchema),
  can: z.strictObject({
    authorise: z.boolean(),
    cancel: z.boolean(),
    receive: z.boolean(),
    dispose: z.boolean(),
    linkCredit: z.boolean(),
    dispatch: z.boolean(),
    settle: z.boolean(),
  }),
});
export type StockReturnView = z.infer<typeof StockReturnViewSchema>;
