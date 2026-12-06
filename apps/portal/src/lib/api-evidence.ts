import 'server-only';

import {
  CreateDocumentBodySchema,
  CustomerQuotationViewSchema,
  DocumentVersionDtoSchema,
  PortalAddEvidenceBodySchema,
  PortalEvidenceUploadStatusSchema,
  type CustomerQuotationView,
  type PortalAddEvidenceBody,
  type PortalEvidenceUploadStatus,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from './api';
import type { Session } from './session';

// Server-only calls for the customer's evidence files on a quotation version (C28): upload, scan state, and a missing
// document after the acceptance. Copies the project upload calls (api-projects.ts).

const uuid = z.guid();

function segment(id: string): string {
  if (!uuid.safeParse(id).success) throw new ApiError(404, 'Not found.');
  return id;
}

const quotation = (id: string) => `/v1/portal/quotations/${segment(id)}`;

async function call<T>(
  session: Session,
  path: string,
  schema: z.ZodType<T>,
  init: RequestInit = { method: 'GET' },
): Promise<T> {
  const res = await apiFetch(session, path, init);
  const body: unknown = await res.json().catch(() => undefined);
  if (!res.ok) throw new ApiError(res.status, 'The portal request failed.', body);
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ApiError(502, 'Unexpected response from the portal API.');
  return parsed.data;
}

function jsonWrite(schema: z.ZodType, body: unknown, key?: string, method = 'POST'): RequestInit {
  const checked = schema.safeParse(body);
  if (!checked.success) throw new ApiError(400, 'Invalid request.');
  const headers = new Headers({ 'content-type': 'application/json' });
  if (key !== undefined) headers.set('idempotency-key', key);
  return { method, headers, body: JSON.stringify(checked.data) };
}

const uploadPath =
  /^\/v1\/portal\/quotations\/[0-9a-f-]{36}\/evidence-files\/[0-9a-f-]{36}\/versions\/[0-9a-f-]{36}\/content$/i;
const uploadStart = z.strictObject({
  documentId: uuid,
  versionId: uuid,
  uploadPath: z.string().regex(uploadPath),
});
const uploadMetadata = CreateDocumentBodySchema.pick({
  filename: true,
  declaredMime: true,
  sizeBytes: true,
}).strict();
const uploadResult = DocumentVersionDtoSchema.partial()
  .required({ status: true, scannedAt: true })
  .strict();

/** Uploads one evidence file of a quotation version: declare it, then stream its bytes. */
export async function uploadPortalEvidenceFile(
  session: Session,
  versionId: string,
  file: { filename: string; mime: string; size: number; body: ReadableStream<Uint8Array> },
): Promise<{ documentId: string; versionId: string; status: string; scannedAt: string | null }> {
  const path = `${quotation(versionId)}/evidence-files`;
  const started = await call(
    session,
    path,
    uploadStart,
    jsonWrite(uploadMetadata, {
      filename: file.filename,
      declaredMime: file.mime,
      sizeBytes: file.size,
    }),
  );
  const expected = `${path}/${started.documentId}/versions/${started.versionId}/content`;
  if (started.uploadPath.toLowerCase() !== expected.toLowerCase()) {
    throw new ApiError(502, 'Unexpected upload destination.');
  }
  const init: RequestInit & { duplex: 'half' } = {
    method: 'PUT',
    headers: { 'content-type': file.mime, 'content-length': String(file.size) },
    body: file.body,
    duplex: 'half',
  };
  const version = await call(session, started.uploadPath, uploadResult, init);
  if (
    (version.documentId && version.documentId !== started.documentId) ||
    (version.id && version.id !== started.versionId)
  ) {
    throw new ApiError(502, 'Unexpected upload receipt.');
  }
  return {
    documentId: started.documentId,
    versionId: started.versionId,
    status: version.status,
    scannedAt: version.scannedAt,
  };
}

/** The scan state of an evidence file the customer uploaded to this version. */
export function getPortalEvidenceUploadStatus(
  session: Session,
  versionId: string,
  documentId: string,
): Promise<PortalEvidenceUploadStatus> {
  return call(
    session,
    `${quotation(versionId)}/evidence-files/${segment(documentId)}`,
    PortalEvidenceUploadStatusSchema,
  );
}

/** A missing document after the acceptance (`POST /v1/portal/quotations/:id/evidence`). */
export function addPortalEvidence(
  session: Session,
  versionId: string,
  body: PortalAddEvidenceBody,
  idempotencyKey: string,
): Promise<CustomerQuotationView> {
  return call(
    session,
    `${quotation(versionId)}/evidence`,
    CustomerQuotationViewSchema,
    jsonWrite(PortalAddEvidenceBodySchema, body, idempotencyKey),
  );
}
