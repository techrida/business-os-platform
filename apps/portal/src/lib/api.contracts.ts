import 'server-only';

import {
  PortalContractDtoSchema,
  PortalContractListItemSchema,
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

import { ApiError, apiFetch, uploadPortalDocument } from './api';
import { call, callWithResponse, parseTotalCount, readBody, seg } from './api-call';
import type { Session } from './session';

const SIGNATURE_UPLOAD_PATH =
  /^\/v1\/portal\/contracts\/[0-9a-f-]{36}\/signature-image\/[0-9a-f-]{36}\/versions\/[0-9a-f-]{36}\/content$/i;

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
  const { data, res } = await callWithResponse(
    session,
    '/v1/portal/contracts?' + params.toString(),
    z.array(PortalContractListItemSchema),
  );
  return { items: data, total: parseTotalCount(res, 'GET /v1/portal/contracts') };
}

export function getPortalContract(
  session: Pick<Session, 'accessToken'>,
  id: string,
): Promise<PortalContractDto> {
  return call(session, '/v1/portal/contracts/' + seg(id), PortalContractDtoSchema);
}

export function getPortalContractLink(
  session: Pick<Session, 'accessToken'>,
  id: string,
): Promise<SignedLinkDto> {
  return call(session, '/v1/portal/contracts/' + seg(id) + '/pdf', SignedLinkDtoSchema);
}

export async function recordPortalContractViewed(
  session: Pick<Session, 'accessToken'>,
  id: string,
): Promise<void> {
  const response = await apiFetch(session, '/v1/portal/contracts/' + seg(id) + '/viewed', {
    method: 'POST',
  });
  if (!response.ok)
    throw new ApiError(response.status, 'Could not record contract view', await readBody(response));
}

export function requestSigningCode(
  session: Pick<Session, 'accessToken'>,
  id: string,
): Promise<SigningCodeSent> {
  return call(
    session,
    '/v1/portal/contracts/' + seg(id) + '/signing-code',
    SigningCodeSentSchema,
    post({}),
  );
}

export function signPortalContract(
  session: Pick<Session, 'accessToken'>,
  id: string,
  body: SignContractBody,
): Promise<PortalContractDto> {
  return call(
    session,
    '/v1/portal/contracts/' + seg(id) + '/sign',
    PortalContractDtoSchema,
    post(body),
  );
}

export function declinePortalContract(
  session: Pick<Session, 'accessToken'>,
  id: string,
  body: DeclineContractBody,
): Promise<PortalContractDto> {
  return call(
    session,
    '/v1/portal/contracts/' + seg(id) + '/decline',
    PortalContractDtoSchema,
    post(body),
  );
}

export function uploadSignatureImage(
  session: Pick<Session, 'accessToken'>,
  id: string,
  file: { size: number; body: ReadableStream<Uint8Array> },
): Promise<string> {
  return uploadPortalDocument(session, {
    announcePath: '/v1/portal/contracts/' + seg(id) + '/signature-image',
    uploadPathPattern: SIGNATURE_UPLOAD_PATH,
    unexpectedPathMessage: 'The API returned an unexpected signature upload path',
    uploadFailedMessage: () => 'Signature image upload failed',
    file: { filename: 'signature.png', mime: 'image/png', size: file.size, body: file.body },
  });
}

export function apiErrorCode(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const code = (err.body as { error?: { code?: unknown } } | undefined)?.error?.code;
  return typeof code === 'string' ? code : null;
}
