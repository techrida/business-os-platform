// Vendor delivery notices (unit S08): what the vendor sends from the portal and what vendor and staff read back.
import { z } from 'zod';

import { DocumentVersionStatusSchema } from '../documents.js';
import { limitOffset, multi } from '../list-query.js';
import { QuantityString } from '../quotations.js';

const text = (max: number) => z.string().trim().min(1).max(max);

export const VENDOR_DELIVERY_NOTICE_STATUSES = ['submitted', 'received', 'withdrawn'] as const;
export const VendorDeliveryNoticeStatusSchema = z.enum(VENDOR_DELIVERY_NOTICE_STATUSES);
export type VendorDeliveryNoticeStatus = z.infer<typeof VendorDeliveryNoticeStatusSchema>;

/** The allowed moves of tables.md 8.9: from `submitted` only. */
export const VENDOR_DELIVERY_NOTICE_TRANSITIONS: Readonly<
  Record<VendorDeliveryNoticeStatus, readonly VendorDeliveryNoticeStatus[]>
> = {
  submitted: ['received', 'withdrawn'],
  received: [],
  withdrawn: [],
};

export const VendorDeliveryNoticeLineBodySchema = z.strictObject({
  poLineId: z.guid(),
  quantity: QuantityString,
});
export type VendorDeliveryNoticeLineBody = z.infer<typeof VendorDeliveryNoticeLineBodySchema>;

export const CreateVendorDeliveryNoticeBodySchema = z.strictObject({
  purchaseOrderId: z.guid(),
  vendorReference: text(100),
  dispatchedOn: z.iso.date(),
  expectedOn: z.iso.date().optional(),
  note: text(1000).optional(),
  documentIds: z.array(z.guid()).min(1).max(10),
  lines: z.array(VendorDeliveryNoticeLineBodySchema).max(200).optional(),
});
export type CreateVendorDeliveryNoticeBody = z.infer<typeof CreateVendorDeliveryNoticeBodySchema>;

export const ListVendorDeliveryNoticesQuerySchema = z.strictObject({
  purchaseOrderId: z.guid().optional(),
  status: multi(VendorDeliveryNoticeStatusSchema),
  ...limitOffset(),
});
export type ListVendorDeliveryNoticesQuery = z.infer<typeof ListVendorDeliveryNoticesQuerySchema>;

export const VendorDeliveryNoticeViewSchema = z.strictObject({
  id: z.guid(),
  purchaseOrderId: z.guid(),
  purchaseOrderNumber: z.string(),
  vendorReference: z.string(),
  dispatchedOn: z.iso.date(),
  expectedOn: z.iso.date().nullable(),
  status: VendorDeliveryNoticeStatusSchema,
  /** Staff route only; left out on the portal. */
  receiptId: z.guid().nullable().optional(),
  documents: z.array(
    z.strictObject({
      documentId: z.guid(),
      filename: z.string(),
      scanStatus: DocumentVersionStatusSchema,
    }),
  ),
  lines: z.array(
    z.strictObject({
      poLineId: z.guid(),
      lineNo: z.number().int(),
      description: z.string(),
      quantity: QuantityString,
    }),
  ),
  createdAt: z.string(),
});
export type VendorDeliveryNoticeView = z.infer<typeof VendorDeliveryNoticeViewSchema>;

/** NEW here (section 15): the open order lines the vendor form needs; the portal PO view has no line ids. */
export const VendorDeliveryOrderLinesSchema = z.strictObject({
  purchaseOrderId: z.guid(),
  purchaseOrderNumber: z.string(),
  lines: z.array(
    z.strictObject({
      poLineId: z.guid(),
      lineNo: z.number().int(),
      description: z.string(),
      orderedQuantity: z.string(),
    }),
  ),
});
export type VendorDeliveryOrderLines = z.infer<typeof VendorDeliveryOrderLinesSchema>;
