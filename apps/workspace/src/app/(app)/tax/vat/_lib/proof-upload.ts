import 'server-only';

import { z } from 'zod';

import { ApiError, apiFetch, readBody } from '@/lib/api';
import { call } from '@/lib/api-procurement';
import type { Session } from '@/lib/session';

const UploadStartSchema = z.object({
  documentId: z.guid(),
  versionId: z.guid(),
  uploadPath: z.string(),
});

const UPLOAD_PATH = /^\/v1\/tax\/proof-files\/[0-9a-f-]{36}\/versions\/[0-9a-f-]{36}\/content$/i;

export async function uploadTaxProof(
  session: Session,
  file: {
    ownerType: 'tax_return' | 'tax_payment';
    taxReturnId?: string;
    filename: string;
    mime: string;
    size: number;
    body: ReadableStream<Uint8Array>;
  },
): Promise<string> {
  const started = await call(session, '/v1/tax/proof-files', UploadStartSchema, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ownerType: file.ownerType,
      ...(file.ownerType === 'tax_return' ? { taxReturnId: file.taxReturnId } : {}),
      filename: file.filename,
      declaredMime: file.mime,
      sizeBytes: file.size,
    }),
  });
  if (!UPLOAD_PATH.test(started.uploadPath)) {
    throw new ApiError(502, 'The API returned an upload path in an unexpected form');
  }
  const res = await apiFetch(session, started.uploadPath, {
    method: 'PUT',
    headers: { 'content-type': file.mime, 'content-length': String(file.size) },
    body: file.body,
    duplex: 'half',
  } as RequestInit);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      `PUT proof content failed with ${res.status}`,
      await readBody(res),
    );
  }
  return started.documentId;
}
