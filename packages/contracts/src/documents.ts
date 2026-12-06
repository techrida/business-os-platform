// Contracts for document upload and download. Serves the NFR "no unscanned file is ever served":
// a version is only downloadable once its status is `clean`, and links are short-lived.
import { z } from 'zod';

import { ALLOWED_MIME } from './constants/documents.js';
export { ALLOWED_MIME, MAX_UPLOAD_BYTES, PDF_PREPARE_WITHIN_MS } from './constants/documents.js';

const isoDateTime = z.iso.datetime({ offset: true });

export const AllowedMimeSchema = z.enum(ALLOWED_MIME);
export type AllowedMime = z.infer<typeof AllowedMimeSchema>;

export const DOCUMENT_VERSION_STATUSES = [
  'awaiting_content',
  'quarantined',
  'clean',
  'infected',
  'rejected',
  'scan_failed',
] as const;
export const DocumentVersionStatusSchema = z.enum(DOCUMENT_VERSION_STATUSES);
export type DocumentVersionStatus = z.infer<typeof DocumentVersionStatusSchema>;

/**
 * Body of `POST /v1/documents`. `declaredMime` and the size limit are NOT checked here on purpose:
 * the service answers an unsupported type with 415 and an oversized file with 413, which a schema
 * failure (400) would hide.
 */
export const CreateDocumentBodySchema = z.object({
  ownerType: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  ownerId: z.guid(),
  /** A bare file name: no path separators or control characters (it ends up in a download header). */
  filename: z
    .string()
    .min(1)
    .max(255)
    // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
    .regex(/^[^/\\\u0000-\u001f\u007f]+$/, 'must be a file name without path separators'),
  declaredMime: z.string().min(1).max(127),
  sizeBytes: z.number().int().positive(),
});
export type CreateDocumentBody = z.infer<typeof CreateDocumentBodySchema>;

// Fields follow app.document_versions in section 4.
export const DocumentVersionDtoSchema = z.object({
  id: z.guid(),
  documentId: z.guid(),
  version: z.number().int().min(1),
  filename: z.string(),
  declaredMime: z.string(),
  detectedMime: z.string().nullable(),
  sizeBytes: z.number().int().nonnegative(),
  /** Hex of the SHA-256 of the content; null until the content has been received. */
  sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  status: DocumentVersionStatusSchema,
  scanSignature: z.string().nullable(),
  /** When the virus scan finished; null before it, and for a file the deployment did not scan (scan mode off). */
  scannedAt: isoDateTime.nullable(),
  uploadedBy: z.guid().nullable(),
  createdAt: isoDateTime,
});
export type DocumentVersionDto = z.infer<typeof DocumentVersionDtoSchema>;

export const SignedLinkDtoSchema = z.object({
  url: z.string().min(1),
  expiresAt: isoDateTime,
});
export type SignedLinkDto = z.infer<typeof SignedLinkDtoSchema>;
