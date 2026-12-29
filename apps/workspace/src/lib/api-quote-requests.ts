import 'server-only';

import {
  QuoteRequestDetailSchema,
  QuoteRequestListItemSchema,
  type QuoteRequestDetail,
  type QuoteRequestListItem,
} from '@bos/contracts';
import { z } from 'zod';

import { call, jsonInit, seg } from './api-call';
import type { Session } from './session';

/** `GET /v1/quote-requests`: incoming requests in the acting entity, requested first then newest. */
export function listQuoteRequests(session: Session): Promise<QuoteRequestListItem[]> {
  return call(session, '/v1/quote-requests', z.array(QuoteRequestListItemSchema));
}

/** `GET /v1/quote-requests/:id`: the request and its lines. */
export function getQuoteRequest(session: Session, id: string): Promise<QuoteRequestDetail> {
  return call(session, `/v1/quote-requests/${seg(id)}`, QuoteRequestDetailSchema);
}

/** `POST /v1/quote-requests/:id/dismiss`: closes an open request. */
export function dismissQuoteRequest(session: Session, id: string): Promise<QuoteRequestDetail> {
  return call(
    session,
    `/v1/quote-requests/${seg(id)}/dismiss`,
    QuoteRequestDetailSchema,
    jsonInit('POST'),
  );
}

/** `POST /v1/quote-requests/:id/mark-converted`: links the quotation the request became. */
export function markQuoteRequestConverted(
  session: Session,
  id: string,
  quotationId: string,
): Promise<QuoteRequestDetail> {
  return call(
    session,
    `/v1/quote-requests/${seg(id)}/mark-converted`,
    QuoteRequestDetailSchema,
    jsonInit('POST', { quotationId }),
  );
}
