import 'server-only';

import {
  CreateQuoteRequestBodySchema,
  PortalQuoteRequestCatalogItemSchema,
  PortalQuoteRequestSchema,
  type CreateQuoteRequestBody,
  type PortalQuoteRequest,
  type PortalQuoteRequestCatalogItem,
} from '@bos/contracts';
import { z } from 'zod';

import { call } from './api-call';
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
