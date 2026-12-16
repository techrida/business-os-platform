import 'server-only';

import { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/api';
import type { Session } from '@/lib/session';

const UploadStartSchema = z.object({
  documentId: z.guid(),
  versionId: z.guid(),
  uploadPath: z.string(),
});

const UPLOAD_PATH = /^\/v1\/tax\/proof-files\/[0-9a-f-]{36}\/versions\/[0-9a-f-]{36}\/content$/i;

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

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
  const startRes = await apiFetch(session, '/v1/tax/proof-files', {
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
  const startBody = await readBody(startRes);
  if (!startRes.ok) {
    throw new ApiError(
      startRes.status,
      `POST /v1/tax/proof-files failed with ${startRes.status}`,
      startBody,
    );
  }
  const started = UploadStartSchema.safeParse(startBody);
  if (!started.success) {
    throw new ApiError(502, 'POST /v1/tax/proof-files returned an invalid body');
  }
  if (!UPLOAD_PATH.test(started.data.uploadPath)) {
    throw new ApiError(502, 'The API returned an upload path in an unexpected form');
  }
  const res = await apiFetch(session, started.data.uploadPath, {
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
  return started.data.documentId;
}
