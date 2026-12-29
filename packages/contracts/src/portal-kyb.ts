import { z } from 'zod';

import {
  CHECKLIST_ITEM_KEYS,
  ChecklistItemStatusSchema,
  VerificationStatusSchema,
  type VerificationStatus,
} from './crm.js';
import { DocumentVersionStatusSchema } from './documents.js';

const isoDateTime = z.iso.datetime({ offset: true });

export const PORTAL_KYB_DOC_TYPES = CHECKLIST_ITEM_KEYS;
export const PortalKybDocTypeSchema = z.enum(CHECKLIST_ITEM_KEYS);
export type PortalKybDocType = z.infer<typeof PortalKybDocTypeSchema>;

export const PortalKybChecklistItemSchema = z.strictObject({
  key: PortalKybDocTypeSchema,
  required: z.boolean(),
  status: ChecklistItemStatusSchema,
  documentId: z.guid().nullable(),
  expiresOn: z.iso.date().nullable(),
  rejectionReason: z.string().nullable(),
});
export type PortalKybChecklistItem = z.infer<typeof PortalKybChecklistItemSchema>;

export const PortalKybDocumentSchema = z.strictObject({
  documentId: z.guid(),
  documentVersionId: z.guid(),
  docType: PortalKybDocTypeSchema.nullable(),
  filename: z.string(),
  uploadedAt: isoDateTime,
  status: DocumentVersionStatusSchema,
  reviewStatus: ChecklistItemStatusSchema.nullable(),
  rejectionReason: z.string().nullable(),
});
export type PortalKybDocument = z.infer<typeof PortalKybDocumentSchema>;

export const PortalKybResponseSchema = z.strictObject({
  status: VerificationStatusSchema.nullable(),
  checklist: z.array(PortalKybChecklistItemSchema),
  documents: z.array(PortalKybDocumentSchema),
  decisionNote: z.string().nullable(),
});
export type PortalKybResponse = z.infer<typeof PortalKybResponseSchema>;

export const PortalKybUploadResponseSchema = z.strictObject({
  documentId: z.guid(),
  versionId: z.guid(),
  docType: PortalKybDocTypeSchema,
  filename: z.string(),
  uploadedAt: isoDateTime,
  status: DocumentVersionStatusSchema,
  caseStatus: VerificationStatusSchema,
  resetForReverification: z.boolean(),
});
export type PortalKybUploadResponse = z.infer<typeof PortalKybUploadResponseSchema>;

export const PORTAL_KYB_REQUIRED_DOC_TYPES = [
  'registration_certificate',
  'pan_vat_certificate',
  'authorised_signatory_id',
] as const satisfies readonly (typeof CHECKLIST_ITEM_KEYS)[number][];

export const portalKybCaseStatusLabel = (status: VerificationStatus | null): string => {
  switch (status) {
    case null:
      return 'Not started';
    case 'draft':
      return 'Draft';
    case 'submitted':
      return 'Under review';
    case 'approved':
      return 'Verified';
    case 'rejected':
      return 'Rejected';
    case 'expired':
      return 'Expired';
    case 'withdrawn':
      return 'Withdrawn';
  }
};
