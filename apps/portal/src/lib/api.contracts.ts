import 'server-only';

import {
  DeclineContractBodySchema,
  PortalContractDtoSchema,
  PortalContractListItemSchema,
  RequestSigningCodeBodySchema,
  SignContractBodySchema,
  SignatureImageUploadSchema,
  SignedLinkDtoSchema,
  SigningCodeSentSchema,
  type DeclineContractBody,
  type PortalContractDto,
  type PortalContractListItem,
  type SignContractBody,
  type SignedLinkDto,
  type SigningCodeSent,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from './api';
import type { Session } from './session';

const segment = (id: string): string => encodeURIComponent(id);

async function readBody(res: Response): Promise<unknown> {
  const body = await res.text();
  if (body === '') return undefined;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return body;
  }
}

async function callWithResponse<T>(
  session: Pick<Session, 'accessToken'>,
  path: string,
  schema: z.ZodType<T>,
  init: RequestInit = { method: 'GET' },
): Promise<{ data: T; response: Response }> {
  const response = await apiFetch(session as Session, path, init);
  const body = await readBody(response);
  if (!response.ok) throw new ApiError(response.status, 'Portal contract request failed', body);
  const parsed = schema.safeParse(body);
  if (!parsed.success)
    throw new ApiError(502, 'Portal contract response was invalid', parsed.error.issues);
  return { data: parsed.data, response };
}

async function call<T>(
  session: Pick<Session, 'accessToken'>,
  path: string,
  schema: z.ZodType<T>,
  init: RequestInit = { method: 'GET' },
): Promise<T> {
  return (await callWithResponse(session, path, schema, init)).data;
}

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export async function listPortalContracts(
  session: Pick<Session, 'accessToken'>,
  query: { page: number; limit: number },
): Promise<{ items: PortalContractListItem[]; total: number }> {
  const params = new URLSearchParams({ page: String(query.page), limit: String(query.limit) });
  const { data, response } = await callWithResponse(
    session,
    '/v1/portal/contracts?' + params.toString(),
    z.array(PortalContractListItemSchema),
  );
  const raw = response.headers.get('x-total-count');
  const total = raw !== null && /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(total))
    throw new ApiError(502, 'Portal contracts response had no valid X-Total-Count', raw);
  return { items: data, total };
}

export function getPortalContract(
  session: Pick<Session, 'accessToken'>,
  id: string,
): Promise<PortalContractDto> {
  return call(session, '/v1/portal/contracts/' + segment(id), PortalContractDtoSchema);
}

export function getPortalContractLink(
  session: Pick<Session, 'accessToken'>,
  id: string,
): Promise<SignedLinkDto> {
  return call(session, '/v1/portal/contracts/' + segment(id) + '/pdf', SignedLinkDtoSchema);
}

export async function recordPortalContractViewed(
  session: Pick<Session, 'accessToken'>,
  id: string,
): Promise<void> {
  const response = await apiFetch(
    session as Session,
    '/v1/portal/contracts/' + segment(id) + '/viewed',
    { method: 'POST' },
  );
  if (!response.ok)
    throw new ApiError(response.status, 'Could not record contract view', await readBody(response));
}

export function requestSigningCode(
  session: Pick<Session, 'accessToken'>,
  id: string,
): Promise<SigningCodeSent> {
  return call(
    session,
    '/v1/portal/contracts/' + segment(id) + '/signing-code',
    SigningCodeSentSchema,
    post(RequestSigningCodeBodySchema.parse({})),
  );
}

export function signPortalContract(
  session: Pick<Session, 'accessToken'>,
  id: string,
  body: SignContractBody,
): Promise<PortalContractDto> {
  return call(
    session,
    '/v1/portal/contracts/' + segment(id) + '/sign',
    PortalContractDtoSchema,
    post(SignContractBodySchema.parse(body)),
  );
}

export function declinePortalContract(
  session: Pick<Session, 'accessToken'>,
  id: string,
  body: DeclineContractBody,
): Promise<PortalContractDto> {
  return call(
    session,
    '/v1/portal/contracts/' + segment(id) + '/decline',
    PortalContractDtoSchema,
    post(DeclineContractBodySchema.parse(body)),
  );
}

export async function uploadSignatureImage(
  session: Pick<Session, 'accessToken'>,
  id: string,
  file: { size: number; body: ReadableStream<Uint8Array> },
): Promise<string> {
  const start = await call(
    session,
    '/v1/portal/contracts/' + segment(id) + '/signature-image',
    SignatureImageUploadSchema,
    post({ filename: 'signature.png', declaredMime: 'image/png', sizeBytes: file.size }),
  );
  const uploadPath =
    /^\/v1\/portal\/contracts\/[0-9a-f-]{36}\/signature-image\/[0-9a-f-]{36}\/versions\/[0-9a-f-]{36}\/content$/i;
  if (!uploadPath.test(start.uploadPath))
    throw new ApiError(502, 'The API returned an unexpected signature upload path');
  const response = await apiFetch(session as Session, start.uploadPath, {
    method: 'PUT',
    headers: { 'content-type': 'image/png', 'content-length': String(file.size) },
    body: file.body,
    duplex: 'half',
  } as RequestInit);
  if (!response.ok)
    throw new ApiError(response.status, 'Signature image upload failed', await readBody(response));
  return start.documentId;
}

export function apiErrorCode(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const code = (err.body as { error?: { code?: unknown } } | undefined)?.error?.code;
  return typeof code === 'string' ? code : null;
}
