import 'server-only';

import {
  type InvoiceDetail,
  type InvoiceHoldDto,
  InvoiceHoldDtoSchema,
  type OpenInvoiceHoldBody,
  type ResolveInvoiceHoldBody,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/api';
import type { Session } from '@/lib/session';

import type { Can } from '../_lib/gates';

/**
 * Holds on one invoice (unit C24): the list the detail page shows and the commands its dialogs send. Server-only: every
 * call carries the user's access token. Bodies are parsed with the contract, so a drifting API fails as 502.
 */

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

async function parse<T>(res: Response, label: string, schema: z.ZodType<T>): Promise<T> {
  const body = await readBody(res);
  if (!res.ok) throw new ApiError(res.status, `${label} failed with ${res.status}`, body);
  const parsed = schema.safeParse(body);
  if (!parsed.success)
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  return parsed.data;
}

const listPath = (invoiceId: string) =>
  `/v1/receivables/invoices/${encodeURIComponent(invoiceId)}/holds`;
const resolvePath = (holdId: string) =>
  `/v1/receivables/invoice-holds/${encodeURIComponent(holdId)}/resolve`;

/** `GET /v1/receivables/invoices/:id/holds`: newest first. 403 without `ar.read`. */
export async function getInvoiceHolds(
  session: Session,
  invoiceId: string,
): Promise<InvoiceHoldDto[]> {
  const res = await apiFetch(session, listPath(invoiceId));
  return parse(res, 'GET /v1/receivables/invoices/:id/holds', z.array(InvoiceHoldDtoSchema));
}

/** `POST /v1/receivables/invoices/:id/holds`. */
export async function openInvoiceHold(
  session: Session,
  invoiceId: string,
  body: OpenInvoiceHoldBody,
  key: string,
): Promise<InvoiceHoldDto> {
  const res = await apiFetch(session, listPath(invoiceId), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': key },
    body: JSON.stringify(body),
  });
  return parse(res, 'POST /v1/receivables/invoices/:id/holds', InvoiceHoldDtoSchema);
}

/** `POST /v1/receivables/invoice-holds/:id/resolve`. */
export async function resolveInvoiceHold(
  session: Session,
  holdId: string,
  body: ResolveInvoiceHoldBody,
  key: string,
): Promise<InvoiceHoldDto> {
  const res = await apiFetch(session, resolvePath(holdId), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': key },
    body: JSON.stringify(body),
  });
  return parse(res, 'POST /v1/receivables/invoice-holds/:id/resolve', InvoiceHoldDtoSchema);
}

/**
 * The holds the detail page shows: only an issued tax invoice or debit note can carry one, and only a role that reads
 * receivables is asked. Any failure leaves the card out; the rest of the invoice stands.
 */
export async function invoiceHoldsOf(
  session: Session,
  invoice: Pick<InvoiceDetail['invoice'], 'id' | 'kind' | 'status'>,
  can: Can,
): Promise<InvoiceHoldDto[] | null> {
  if (invoice.status !== 'issued') return null;
  if (invoice.kind !== 'tax_invoice' && invoice.kind !== 'debit_note') return null;
  if (!can('ar.read')) return null;
  return getInvoiceHolds(session, invoice.id).catch((): null => null);
}
