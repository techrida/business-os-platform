// Purchase request files (unit S01): routes GET/POST/PATCH/DELETE /v1/procurement/purchase-requests/:id/attachments.
import { z } from 'zod';

import { DocumentVersionStatusSchema } from '../documents.js';

export const PR_ATTACHMENT_KINDS = ['specification', 'emergency_evidence', 'other'] as const;
export const PrAttachmentKindSchema = z.enum(PR_ATTACHMENT_KINDS);
export type PrAttachmentKind = z.infer<typeof PrAttachmentKindSchema>;

export const LinkPurchaseRequestFileBodySchema = z.strictObject({
  documentId: z.guid(),
  kind: PrAttachmentKindSchema,
  shareWithVendors: z.boolean(),
});
export type LinkPurchaseRequestFileBody = z.infer<typeof LinkPurchaseRequestFileBodySchema>;

export const UpdatePurchaseRequestAttachmentBodySchema = z.strictObject({
  kind: PrAttachmentKindSchema.optional(),
  shareWithVendors: z.boolean().optional(),
});
export type UpdatePurchaseRequestAttachmentBody = z.infer<
  typeof UpdatePurchaseRequestAttachmentBodySchema
>;

export const PurchaseRequestAttachmentViewSchema = z.strictObject({
  id: z.guid(),
  documentId: z.guid(),
  /** The newest version that was not rejected; null when the document has none (never shown then). */
  versionId: z.guid().nullable(),
  filename: z.string(),
  mimeType: z.string(),
  kind: PrAttachmentKindSchema,
  shareWithVendors: z.boolean(),
  scanStatus: DocumentVersionStatusSchema,
  addedByName: z.string(),
  createdAt: z.string(),
});
export type PurchaseRequestAttachmentView = z.infer<typeof PurchaseRequestAttachmentViewSchema>;
