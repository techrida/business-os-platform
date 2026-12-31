import 'server-only';

import {
  CreateQuoteRequestBodySchema,
  PortalQuoteRequestCatalogItemSchema,
  PortalQuoteRequestSchema,
  UpdateQuoteRequestBodySchema,
  type CreateQuoteRequestBody,
  type PortalQuoteRequest,
  type PortalQuoteRequestCatalogItem,
  type UpdateQuoteRequestBody,
} from '@bos/contracts';
import { z } from 'zod';

import { call, seg } from './api-call';
import type { Session } from './session';

/** `GET /v1/portal/quote-requests/catalog`: only this customer's visible items, never internal fields. */
export function listPortalQuoteRequestCatalog(
  session: Pick<Session, 'accessToken'>,
): Promise<PortalQuoteRequestCatalogItem[]> {
  return call(
    session,
    '/v1/portal/quote-requests/catalog',
    z.array(PortalQuoteRequestCatalogItemSchema),
  );
}

/** `GET /v1/portal/quote-requests`: the customer's submitted requests, newest first. */
export function listPortalQuoteRequests(
  session: Pick<Session, 'accessToken'>,
): Promise<PortalQuoteRequest[]> {
  return call(session, '/v1/portal/quote-requests', z.array(PortalQuoteRequestSchema));
}

/** `POST /v1/portal/quote-requests`: submits a request. No PDF is generated. */
export function createPortalQuoteRequest(
  session: Pick<Session, 'accessToken'>,
  body: CreateQuoteRequestBody,
): Promise<PortalQuoteRequest> {
  const parsed = CreateQuoteRequestBodySchema.parse(body);
  return call(session, '/v1/portal/quote-requests', PortalQuoteRequestSchema, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(parsed),
  });
}

/** `GET /v1/portal/quote-requests/:id`: one of the caller's requests, closed ones included. */
export function getPortalQuoteRequest(
  session: Pick<Session, 'accessToken'>,
  id: string,
): Promise<PortalQuoteRequest> {
  return call(session, `/v1/portal/quote-requests/${seg(id)}`, PortalQuoteRequestSchema);
}

/** `PATCH /v1/portal/quote-requests/:id`: edits an open request; the API re-prices catalogue lines. */
export function updatePortalQuoteRequest(
  session: Pick<Session, 'accessToken'>,
  id: string,
  body: UpdateQuoteRequestBody,
): Promise<PortalQuoteRequest> {
  const parsed = UpdateQuoteRequestBodySchema.parse(body);
  return call(session, `/v1/portal/quote-requests/${seg(id)}`, PortalQuoteRequestSchema, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(parsed),
  });
}
