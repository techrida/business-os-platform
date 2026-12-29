import 'server-only';

import {
  PortalKybDocTypeSchema,
  PortalKybResponseSchema,
  PortalKybUploadResponseSchema,
  type PortalKybDocType,
  type PortalKybResponse,
  type PortalKybUploadResponse,
} from '@bos/contracts';

import { ApiError, apiFetch } from './api';
import { call, readBody, seg } from './api-call';
import type { Session } from './session';

export function getPortalKyb(session: Pick<Session, 'accessToken'>): Promise<PortalKybResponse> {
  return call(session, '/v1/portal/kyb', PortalKybResponseSchema);
}

export async function uploadPortalKybDocument(
  session: Pick<Session, 'accessToken'>,
  docType: PortalKybDocType,
  file: { filename: string; mime: string; size: number; body: ReadableStream<Uint8Array> },
): Promise<PortalKybUploadResponse> {
  const checked = PortalKybDocTypeSchema.parse(docType);
  const path = `/v1/portal/kyb/documents?docType=${encodeURIComponent(checked)}`;
  const res = await apiFetch(session, path, {
    method: 'POST',
    headers: {
      'content-type': file.mime,
      'content-length': String(file.size),
      'x-file-name': encodeURIComponent(file.filename),
    },
    body: file.body,
    duplex: 'half',
  } as RequestInit);
  const body = await readBody(res);
  if (!res.ok) throw new ApiError(res.status, `POST ${path} failed with ${res.status}`, body);
  const parsed = PortalKybUploadResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(
      502,
      'POST /v1/portal/kyb/documents returned an invalid body',
      parsed.error.issues,
    );
  }
  return parsed.data;
}

export async function openPortalKybDocument(
  session: Pick<Session, 'accessToken'>,
  documentId: string,
): Promise<Response> {
  const path = `/v1/portal/kyb/documents/${seg(documentId)}/file`;
  const res = await apiFetch(session, path, { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(res.status, `GET ${path} failed with ${res.status}`, await readBody(res));
  }
  return res;
}
