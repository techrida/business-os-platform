// Returns to vendors (P7 unit S35; names/supply/api.md 3.17). Shared return types are in returns.ts (S34).
import { z } from 'zod';

import { QuantityString } from '../quotations.js';
import { CatalogItemTrackingSchema } from './catalogue.js';
import { VENDOR_RETURN_STATUSES } from './returns.js';
import { StockQuantityString } from './stock.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const ver = { expectedVersion: z.number().int().min(1) };

export type VendorReturnStatus = (typeof VENDOR_RETURN_STATUSES)[number];

/** names/supply/tables.md 8.5, vendor rows. */
export const VENDOR_RETURN_TRANSITIONS: Readonly<
  Record<VendorReturnStatus, readonly VendorReturnStatus[]>
> = {
  draft: ['dispatched', 'cancelled'],
  dispatched: ['settled'],
  settled: [],
  cancelled: [],
};
export function canTransitionVendorReturn(
  from: VendorReturnStatus,
  to: VendorReturnStatus,
): boolean {
  return VENDOR_RETURN_TRANSITIONS[from].includes(to);
}

export const VendorReturnLineBodySchema = z.strictObject({
  receiptLineId: z.guid(),
  locationId: z.guid(),
  batchId: z.guid().optional(),
  quantity: QuantityString,
  serialIds: z.array(z.guid()).max(1000).optional(),
});
export type VendorReturnLineBody = z.infer<typeof VendorReturnLineBodySchema>;

export const CreateVendorReturnBodySchema = z.strictObject({
  purchaseOrderId: z.guid(),
  warehouseId: z.guid(),
  reason: text(1000),
  sourceReturnLineId: z.guid().optional(),
  lines: z.array(VendorReturnLineBodySchema).min(1).max(200),
});
export type CreateVendorReturnBody = z.infer<typeof CreateVendorReturnBodySchema>;

export const DispatchVendorReturnBodySchema = z.strictObject({
  dispatchedOn: z.iso.date(),
  ...ver,
});
export type DispatchVendorReturnBody = z.infer<typeof DispatchVendorReturnBodySchema>;

export const SettleVendorReturnBodySchema = z
  .strictObject({
    creditDocumentId: z.guid().optional(),
    replacementReceiptId: z.guid().optional(),
    ...ver,
  })
  .refine((b) => (b.creditDocumentId === undefined) !== (b.replacementReceiptId === undefined), {
    message: 'Choose a credit note or a replacement receipt.',
  });
export type SettleVendorReturnBody = z.infer<typeof SettleVendorReturnBodySchema>;

/** NEW (S35): what the New vendor return page reads. Exactly one of the two ids. */
export const VendorReturnSourceQuerySchema = z
  .strictObject({ receiptId: z.guid().optional(), returnLineId: z.guid().optional() })
  .refine((q) => (q.receiptId === undefined) !== (q.returnLineId === undefined), {
    message: 'Give a receipt or a return line.',
  });
export type VendorReturnSourceQuery = z.infer<typeof VendorReturnSourceQuerySchema>;

export const VendorReturnSourceLineSchema = z.strictObject({
  receiptLineId: z.guid(),
  lineNo: z.number().int(),
  itemId: z.guid(),
  itemCode: z.string(),
  itemName: z.string(),
  tracking: CatalogItemTrackingSchema,
  unitCode: z.string(),
  receivedQuantity: QuantityString,
  /** Quantity of this receipt line on vendor returns that are not cancelled. */
  onOpenReturns: StockQuantityString,
  /** receivedQuantity minus onOpenReturns, never below 0. */
  returnable: StockQuantityString,
  places: z.array(
    z.strictObject({
      locationId: z.guid(),
      locationCode: z.string(),
      locationKind: z.enum(['storage', 'quarantine']),
      batchId: z.guid().nullable(),
      batchNo: z.string().nullable(),
      /** On hand minus reserved at this place. */
      available: StockQuantityString,
    }),
  ),
  serials: z.array(z.strictObject({ id: z.guid(), serialNo: z.string(), locationId: z.guid() })),
});
export type VendorReturnSourceLine = z.infer<typeof VendorReturnSourceLineSchema>;

export const VendorReturnSourceSchema = z.strictObject({
  receiptId: z.guid(),
  receiptNumber: z.string(),
  purchaseOrderId: z.guid(),
  purchaseOrderNumber: z.string(),
  vendorId: z.guid(),
  vendorName: z.string(),
  warehouseId: z.guid(),
  sourceReturnLineId: z.guid().nullable(),
  lines: z.array(VendorReturnSourceLineSchema),
});
export type VendorReturnSource = z.infer<typeof VendorReturnSourceSchema>;
