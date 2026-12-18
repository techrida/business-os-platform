import 'server-only';

import { z } from 'zod';

import { ApiError, apiFetch, readBody } from '@/lib/api';
import type { Session } from '@/lib/session';

const UploadStartSchema = z.object({
  documentId: z.guid(),
  versionId: z.guid(),
  uploadPath: z.string(),
});

export interface TwoStepProofUploadOptions {
  startPath: string;
  startBody: Record<string, unknown>;
  startHeaders?: Record<string, string>;
  uploadPathPattern: RegExp;
  mime: string;
  size: number;
  body: ReadableStream<Uint8Array>;
  putFailureStatus?: number;
  putFailureMessage?: (status: number) => string;
}

export async function streamTwoStepProofUpload(
  session: Session,
  opts: TwoStepProofUploadOptions,
): Promise<string> {
  const startRes = await apiFetch(session, opts.startPath, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(opts.startHeaders ?? {}) },
    body: JSON.stringify(opts.startBody),
  });
  const startBody = await readBody(startRes);
  if (!startRes.ok) {
    throw new ApiError(
      startRes.status,
      `POST ${opts.startPath} failed with ${startRes.status}`,
      startBody,
    );
  }
  const started = UploadStartSchema.safeParse(startBody);
  if (!started.success) {
    throw new ApiError(502, `POST ${opts.startPath} returned an invalid body`);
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
