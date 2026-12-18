import 'server-only';

import {
  type ContactDto,
  QuotationLineFromItemSchema,
  type QuotationLineFromItem,
  ContactDtoSchema,
  type CustomerDto,
  CustomerDtoSchema,
  type OpportunityDto,
  OpportunityDtoSchema,
  type QuotationDto,
  QuotationDtoSchema,
  type QuotationPreviewBody,
  type CreateQuotationBody,
  type UpdateQuotationDraftBody,
} from '@bos/contracts';
import { z } from 'zod';

import type { Currency } from './model';

import { call, jsonInit, seg } from '@/lib/api-call';
import type { Session } from '@/lib/session';

import {
  type PaymentTerm,
  PaymentTermSchema,
  PreviewResultSchema,
  type PreviewResult,
  SavedVersionSchema,
} from './schemas';

/**
 * Calls from the workspace BFF to the quotation API. Server-only: every call carries the user's
 * access token. Every response is parsed with a schema, so an API that drifts fails here (502)
 * instead of painting `undefined` on the screen.
 *
 * The four write/preview paths are the ones in the brief. The read paths (`GET`) and the lookup
 * lists are assumptions the lead should confirm against the API when it lands.
 */

/** A list may arrive bare or as `{ items }`; the builder accepts both. */
const list = <T extends z.ZodType>(item: T) =>
  z.union([z.array(item), z.object({ items: z.array(item) }).transform((o) => o.items)]);

// ---- Writes and preview (paths from the brief) ----------------------------------------------

/** The API refuses a create without an Idempotency-Key (400); a retry with the same key returns the first answer. */
export function createQuotation(
  session: Session,
  body: CreateQuotationBody,
  idempotencyKey: string,
): Promise<QuotationDto> {
  return call(
    session,
    '/v1/quotations',
    QuotationDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function updateDraft(
  session: Session,
  quotationId: string,
  versionId: string,
  body: UpdateQuotationDraftBody,
): Promise<{ version: number }> {
  return call(
    session,
    `/v1/quotations/${seg(quotationId)}/versions/${seg(versionId)}`,
    SavedVersionSchema,
    jsonInit('PUT', body),
  );
}

export function previewVersion(
  session: Session,
  quotationId: string,
  versionId: string,
  body: QuotationPreviewBody,
): Promise<PreviewResult> {
  return call(
    session,
    `/v1/quotations/${seg(quotationId)}/versions/${seg(versionId)}/preview`,
    PreviewResultSchema,
    jsonInit('POST', body),
  );
}

/**
 * Like create, submit needs an Idempotency-Key (400 without one). `approverUserId` names the one person who
 * decides the first approval step; without it every eligible approver of that step sees it.
 */
export function submitVersion(
  session: Session,
  quotationId: string,
  versionId: string,
  expectedVersion: number,
  idempotencyKey: string,
  approverUserId?: string,
): Promise<unknown> {
  return call(
    session,
    `/v1/quotations/${seg(quotationId)}/versions/${seg(versionId)}/submit`,
    z.unknown(),
    jsonInit(
      'POST',
      { expectedVersion, ...(approverUserId === undefined ? {} : { approverUserId }) },
      idempotencyKey,
    ),
  );
}

// ---- Reads (assumed paths) -------------------------------------------------------------------
// The quotation itself is read with `components/p2/quotations/api.ts` `getQuotation`, which parses
// the QuotationDetail that `GET /v1/quotations/:id` returns (parent plus every version).

export function getOpportunity(session: Session, id: string): Promise<OpportunityDto> {
  return call(session, `/v1/opportunities/${seg(id)}`, OpportunityDtoSchema);
}

export function getCustomer(session: Session, id: string): Promise<CustomerDto> {
  return call(session, `/v1/customers/${seg(id)}`, CustomerDtoSchema);
}

export function listContacts(session: Session, customerId: string): Promise<ContactDto[]> {
  return call(session, `/v1/customers/${seg(customerId)}/contacts`, list(ContactDtoSchema));
}

export function listPaymentTerms(session: Session): Promise<PaymentTerm[]> {
  return call(session, '/v1/payment-terms', list(PaymentTermSchema));
}

/** Copies the catalogue values once; the saved line never follows subsequent item edits. */
export function lineFromItem(
  session: Session,
  catalogItemId: string,
  currency: Currency,
): Promise<QuotationLineFromItem> {
  return call(
    session,
    `/v1/quotation-lines/from-item?catalogItemId=${encodeURIComponent(catalogItemId)}&currency=${currency}`,
    QuotationLineFromItemSchema,
  );
}
