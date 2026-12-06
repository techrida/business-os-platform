import 'server-only';

import { type SignedLinkDto, SignedLinkDtoSchema } from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from './api';
import type { Session } from './session';

/** One path segment from a caller-supplied id: encoded, so `../` can never climb out of the route. */
const seg = (id: string): string => encodeURIComponent(id);

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

async function get<T>(session: Session, path: string, schema: z.ZodType<T>): Promise<T> {
  const res = await apiFetch(session, path, { method: 'GET' });
  const body = await readBody(res);
  if (!res.ok) throw new ApiError(res.status, `GET ${path} failed with ${res.status}`, body);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(502, `GET ${path} returned an invalid body`, parsed.error.issues);
  }
  return parsed.data;
}

/** `GET /v1/portal/vendor/rfqs/:id/attachments/:docId/link`: a 60 s signed link to one shared file. */
export function getVendorRfqFileLink(
  session: Session,
  rfqId: string,
  documentId: string,
): Promise<SignedLinkDto> {
  return get(
    session,
    `/v1/portal/vendor/rfqs/${seg(rfqId)}/attachments/${seg(documentId)}/link`,
    SignedLinkDtoSchema,
  );
}
