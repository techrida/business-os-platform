// RFQ files for vendors and quotation revisions (unit S03): routes /v1/procurement/rfqs/:id/attachments,
// POST /v1/procurement/rfqs/:id/quotations/:quotationId/revise, and the files of the vendor portal RFQ view.
import { z } from 'zod';

import { DocumentVersionStatusSchema } from '../documents.js';
import { CurrencySchema } from '../money.js';
import { RecordQuotationBodySchema } from '../procurement.js';
import { NonNegativeDecimalString } from '../quotations.js';

export const LinkRfqFileBodySchema = z.strictObject({
  documentId: z.guid(),
});
export type LinkRfqFileBody = z.infer<typeof LinkRfqFileBodySchema>;

export const RfqAttachmentViewSchema = z.strictObject({
  id: z.guid(),
  documentId: z.guid(),
  /** The newest version that was not rejected; null when the document has none. */
  versionId: z.guid().nullable(),
  filename: z.string(),
  mimeType: z.string(),
  scanStatus: DocumentVersionStatusSchema,
  /** True when the file is a purchase request file marked "Share with vendors". */
  fromPurchaseRequest: z.boolean(),
  addedByName: z.string(),
  createdAt: z.string(),
});
export type RfqAttachmentView = z.infer<typeof RfqAttachmentViewSchema>;

/** A revision carries the whole quotation again; the vendor must be the revised quotation's vendor. */
export const ReviseVendorQuotationBodySchema = RecordQuotationBodySchema;
export type ReviseVendorQuotationBody = z.infer<typeof ReviseVendorQuotationBodySchema>;

/** One shared file as an invited vendor sees it: no owner, scan state or internal id beyond the document id. */
export const VendorPortalRfqFileSchema = z.strictObject({
  documentId: z.guid(),
  filename: z.string(),
  sizeBytes: z.number().int().min(0),
});
export type VendorPortalRfqFile = z.infer<typeof VendorPortalRfqFileSchema>;

/** An older revision of a vendor's quotation, read-only. */
export const QuotationRevisionViewSchema = z.strictObject({
  id: z.guid(),
  revisionNo: z.number().int().min(1),
  supersededById: z.guid().nullable(),
  recordedAt: z.string(),
  total: NonNegativeDecimalString,
  currency: CurrencySchema,
});
export type QuotationRevisionView = z.infer<typeof QuotationRevisionViewSchema>;
