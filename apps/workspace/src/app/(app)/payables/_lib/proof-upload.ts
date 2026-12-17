import 'server-only';

import { z } from 'zod';

import { ApiError, apiFetch, readBody } from '@/lib/api';
import type { Session } from '@/lib/session';

const UploadStartSchema = z.object({
  documentId: z.guid(),
  versionId: z.guid(),
  uploadPath: z.string(),
});

export interface UploadProofFileOptions {
  backendPath: string;
  uploadPathPattern: RegExp;
  ownerField: string;
  ownerId: string;
  idempotencyKey: string;
  filename: string;
  mime: string;
  size: number;
  body: ReadableStream<Uint8Array>;
  putFailureStatus?: number;
  putFailureMessage?: (status: number) => string;
}

export async function uploadProofFile(
  session: Session,
  opts: UploadProofFileOptions,
): Promise<string> {
  const startRes = await apiFetch(session, opts.backendPath, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': opts.idempotencyKey },
    body: JSON.stringify({
      [opts.ownerField]: opts.ownerId,
      filename: opts.filename,
      declaredMime: opts.mime,
      sizeBytes: opts.size,
    }),
  });
  const startBody = await readBody(startRes);
  if (!startRes.ok) {
    throw new ApiError(
      startRes.status,
      `POST ${opts.backendPath} failed with ${startRes.status}`,
      startBody,
    );
  }
  const started = UploadStartSchema.safeParse(startBody);
  if (!started.success) {
    throw new ApiError(502, `POST ${opts.backendPath} returned an invalid body`);
  }
  if (!opts.uploadPathPattern.test(started.data.uploadPath)) {
    throw new ApiError(502, 'The API returned an upload path in an unexpected form');
  }
  const res = await apiFetch(session, started.data.uploadPath, {
    method: 'PUT',
    headers: { 'content-type': opts.mime, 'content-length': String(opts.size) },
    body: opts.body,
    duplex: 'half',
  } as RequestInit);
  if (!res.ok) {
    throw new ApiError(
      opts.putFailureStatus ?? res.status,
      opts.putFailureMessage
        ? opts.putFailureMessage(res.status)
        : `PUT proof content failed with ${res.status}`,
      await readBody(res),
    );
  }
  return started.data.documentId;
}
