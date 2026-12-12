import 'server-only';

import {
  type MoneyTotals,
  type AgingGroupBy,
  type AllocatePaymentBody,
  type ArAgingReport,
  AllocationDtoSchema,
  ArAgingReportSchema,
  type Currency,
  CustomerAdvanceSchema,
  type DeallocateBody,
  InvoiceSettlementSchema,
  InvoiceReminderDtoSchema,
  ReminderPreviewSchema,
  type InvoiceReminderDto,
  type ReminderPreview,
  type SendReminderBody,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  PaymentDtoSchema,
  PaymentListItemSchema,
  type PaymentListItem,
  type PaymentStatus,
  type RejectPaymentBody,
  type ReversePaymentBody,
  type StatementQuery,
  type SubmitPaymentBody,
  type VerifyPaymentBody,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch, readBody } from './api';
import { readMoneyTotals } from './money-totals';
import type { Session } from './session';
import { call, seg } from './api-call';

/**
 * Typed calls from the workspace BFF to the payment and receivable routes (P3 U7 and U8). Server-only:
 * every call carries the user's access token. Each response is parsed with the contract's schema, so
 * an API that drifts fails loudly (502) instead of rendering `undefined`.
 *
 * Serves plan A8: what is paid, open or overdue is derived on the server. Nothing here adds up
 * money; the screens show the strings these calls return.
 *
 * Every command takes its `Idempotency-Key` as a required argument, so a missing key is a compile
 * error. Keeping the same key across a timeout or the in-progress 409 is the caller's job.
 *
 * Paths are assumed (the routes are not built yet): payments live at `/v1/payments`, the ledger
 * reads at `/v1/receivables`.
 */

function command(body: unknown, key: string): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': key },
    body: JSON.stringify(body),
  };
}

function withQuery(path: string, params: Record<string, string | undefined>): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params))
    if (value !== undefined) query.set(name, value);
  return query.size > 0 ? `${path}?${query.toString()}` : path;
}

// ---------------------------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------------------------

/** `GET /v1/payments[?status=]`: a bare array of list rows. */
export function listPayments(session: Session, status?: PaymentStatus) {
  return call(session, withQuery('/v1/payments', { status }), z.array(PaymentListItemSchema));
}

export interface PaymentPageFilter {
  /** Several at once; values outside the contract are dropped, so a hand-edited URL never becomes a filter. */
  status?: readonly string[] | undefined;
  method?: readonly string[] | undefined;
  /** Receipt number, customer name or bank reference; the API ignores one character. */
  q?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

function paymentQuery(filter: PaymentPageFilter, withStatus: boolean): URLSearchParams {
  const query = new URLSearchParams();
  const add = (name: string, values: readonly string[] | undefined, allowed: readonly string[]) => {
    for (const value of new Set((values ?? []).filter((v) => allowed.includes(v)))) {
      if (query.getAll(name).length < 20) query.append(name, value);
    }
  };
  if (withStatus) add('status', filter.status, PAYMENT_STATUSES);
  add('method', filter.method, PAYMENT_METHODS);
  const q = filter.q?.trim();
  if (q) query.set('q', q);
  return query;
}

/**
 * One page of `GET /v1/payments` with the number of all matches (the `X-Total-Count` header), for the list
 * screen. `listPayments` stays for callers that want every row.
 */
export async function listPaymentsPage(
  session: Session,
  filter: PaymentPageFilter = {},
): Promise<{ items: PaymentListItem[]; total: number; totals: MoneyTotals | null }> {
  const query = paymentQuery(filter, true);
  if (filter.limit !== undefined) query.set('limit', String(Math.max(1, Math.floor(filter.limit))));
  if (filter.offset !== undefined) {
    query.set('offset', String(Math.max(0, Math.floor(filter.offset))));
  }
  const path = query.size > 0 ? `/v1/payments?${query.toString()}` : '/v1/payments';
  const res = await apiFetch(session, path);
  const body = await readBody(res);
  if (!res.ok) throw new ApiError(res.status, `GET /v1/payments failed with ${res.status}`, body);
  const parsed = z.array(PaymentListItemSchema).safeParse(body);
  if (!parsed.success) {
    throw new ApiError(502, 'GET /v1/payments returned an invalid body', parsed.error.issues);
  }
  const header = res.headers.get('x-total-count');
  const total = header !== null && /^\d+$/.test(header) ? Number(header) : Number.NaN;
  // A missing or malformed count would silently render a wrong pager, so it fails like a contract drift.
  if (!Number.isSafeInteger(total)) {
    throw new ApiError(502, 'GET /v1/payments returned no valid X-Total-Count', header);
  }
  return { items: parsed.data, total, totals: readMoneyTotals(res) };
}

const PaymentsSummarySchema = z.object({
  total: z.number().int().min(0),
  byStatus: z.record(z.enum(PAYMENT_STATUSES), z.number().int().min(0)),
});
export type PaymentsSummary = z.infer<typeof PaymentsSummarySchema>;

/** `GET /v1/payments/summary`: counts per status for the same search and methods, ignoring the status filter. */
export function getPaymentsSummary(
  session: Session,
  filter: Pick<PaymentPageFilter, 'q' | 'method'> = {},
) {
  const query = paymentQuery(filter, false).toString();
  return call(
    session,
    query === '' ? '/v1/payments/summary' : `/v1/payments/summary?${query}`,
    PaymentsSummarySchema,
  );
}

/** `GET /v1/payments/:id`. */
export function getPayment(session: Session, id: string) {
  return call(session, `/v1/payments/${seg(id)}`, PaymentDtoSchema);
}

/** `GET /v1/payments/:id/allocations`: every row, reversals included (append-only). */
export function listPaymentAllocations(session: Session, id: string) {
  return call(session, `/v1/payments/${seg(id)}/allocations`, z.array(AllocationDtoSchema));
}

/** `POST /v1/payments`: staff entry. The customer is named in the body. */
export function submitPayment(session: Session, body: SubmitPaymentBody, key: string) {
  return call(session, '/v1/payments', PaymentDtoSchema, command(body, key));
}

/** `POST /v1/payments/:id/verify`. The server refuses (403) the person who recorded the payment. */
export function verifyPayment(session: Session, id: string, body: VerifyPaymentBody, key: string) {
  return call(session, `/v1/payments/${seg(id)}/verify`, PaymentDtoSchema, command(body, key));
}

/** `POST /v1/payments/:id/reject`. A reason is required. */
export function rejectPayment(session: Session, id: string, body: RejectPaymentBody, key: string) {
  return call(session, `/v1/payments/${seg(id)}/reject`, PaymentDtoSchema, command(body, key));
}

/** `POST /v1/payments/:id/reverse`: a bounced cheque or an erroneous receipt. Deallocates first. */
export function reversePayment(
  session: Session,
  id: string,
  body: ReversePaymentBody,
  key: string,
) {
  return call(session, `/v1/payments/${seg(id)}/reverse`, PaymentDtoSchema, command(body, key));
}

/** `POST /v1/payments/:id/allocations`: spread a verified payment over open invoices. */
export function allocatePayment(
  session: Session,
  id: string,
  body: AllocatePaymentBody,
  key: string,
) {
  return call(
    session,
    `/v1/payments/${seg(id)}/allocations`,
    z.array(AllocationDtoSchema),
    command(body, key),
  );
}

/** `POST /v1/payments/:id/allocations/:allocationId/reverse`: a deallocation is a reversal row. */
export function deallocate(
  session: Session,
  id: string,
  allocationId: string,
  body: DeallocateBody,
  key: string,
) {
  return call(
    session,
    `/v1/payments/${seg(id)}/allocations/${seg(allocationId)}/reverse`,
    AllocationDtoSchema,
    command(body, key),
  );
}

// ---------------------------------------------------------------------------------------------
// Receivables
// ---------------------------------------------------------------------------------------------

/** `GET /v1/receivables/aging`: buckets by customer and currency, as of Kathmandu "today". */
export function getAging(session: Session) {
  return call(session, '/v1/receivables/aging', ArAgingReportSchema);
}

export interface AgingPageFilter {
  groupBy?: AgingGroupBy | undefined;
  asOf?: string | undefined;
  q?: string | undefined;
  customer?: string | undefined;
  currency?: Currency | undefined;
  page?: number | undefined;
  limit?: number | undefined;
}

/** One page of `GET /v1/receivables/aging` and the number of rows on all pages (`X-Total-Count`). */
export async function getAgingPage(
  session: Session,
  filter: AgingPageFilter = {},
): Promise<{ report: ArAgingReport; total: number }> {
  const path = withQuery('/v1/receivables/aging', {
    groupBy: filter.groupBy,
    asOf: filter.asOf,
    q: filter.q,
    customer: filter.customer,
    currency: filter.currency,
    page: filter.page === undefined ? undefined : String(filter.page),
    limit: filter.limit === undefined ? undefined : String(filter.limit),
  });
  const res = await apiFetch(session, path);
  const body = await readBody(res);
  if (!res.ok) {
    throw new ApiError(res.status, `GET /v1/receivables/aging failed with ${res.status}`, body);
  }
  const parsed = ArAgingReportSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(
      502,
      'GET /v1/receivables/aging returned an invalid body',
      parsed.error.issues,
    );
  }
  const header = res.headers.get('x-total-count');
  const total = header !== null && /^\d+$/.test(header) ? Number(header) : Number.NaN;
  // A missing or malformed count would silently render a wrong pager, so it fails like a contract drift.
  if (!Number.isSafeInteger(total)) {
    throw new ApiError(502, 'GET /v1/receivables/aging returned no valid X-Total-Count', header);
  }
  return { report: parsed.data, total };
}

/**
 * `GET /v1/receivables/customers/:id/statement[?open=true&currency=]`: the customer's invoices with
 * their derived settlement. `open` keeps only items with an open amount; `currency` narrows them.
 */
export function getCustomerStatement(
  session: Session,
  customerId: string,
  filter: { openOnly?: boolean; currency?: string } = {},
) {
  return call(
    session,
    withQuery(`/v1/receivables/customers/${seg(customerId)}/statement`, {
      open: filter.openOnly === true ? 'true' : undefined,
      currency: filter.currency,
    }),
    z.array(InvoiceSettlementSchema),
  );
}

/** `GET /v1/receivables/customers/:id/advance`: unallocated credit, one row per currency. */
export function getCustomerAdvance(session: Session, customerId: string) {
  return call(
    session,
    `/v1/receivables/customers/${seg(customerId)}/advance`,
    z.array(CustomerAdvanceSchema),
  );
}

/** `GET /v1/receivables/customers/:id/statement.pdf?from&to`: the PDF bytes. A refusal throws ApiError with its status. */
export async function getCustomerStatementPdf(
  session: Session,
  customerId: string,
  period: StatementQuery,
): Promise<Uint8Array> {
  const path = withQuery(
    `/v1/receivables/customers/${encodeURIComponent(customerId)}/statement.pdf`,
    {
      from: period.from,
      to: period.to,
    },
  );
  const res = await apiFetch(session, path);
  if (!res.ok)
    throw new ApiError(res.status, `GET ${path} failed with ${res.status}`, await readBody(res));
  return new Uint8Array(await res.arrayBuffer());
}

/** The invoice's reminder log, newest first. */
export function getInvoiceReminders(
  session: Session,
  invoiceId: string,
): Promise<InvoiceReminderDto[]> {
  return call(
    session,
    `/v1/receivables/invoices/${seg(invoiceId)}/reminders`,
    z.array(InvoiceReminderDtoSchema),
  );
}

export function sendInvoiceReminder(
  session: Session,
  invoiceId: string,
  body: SendReminderBody,
  key: string,
): Promise<InvoiceReminderDto> {
  return call(
    session,
    `/v1/receivables/invoices/${seg(invoiceId)}/reminders`,
    InvoiceReminderDtoSchema,
    command(body, key),
  );
}

export function getReminderPreview(session: Session): Promise<ReminderPreview> {
  return call(session, '/v1/receivables/reminders/preview', ReminderPreviewSchema);
}

export async function invoiceRemindersOf(
  session: Session,
  invoice: { id: string; kind: string; status: string },
  canRead: boolean,
): Promise<InvoiceReminderDto[] | null> {
  if (
    !canRead ||
    invoice.status !== 'issued' ||
    !['tax_invoice', 'debit_note'].includes(invoice.kind)
  )
    return null;
  return getInvoiceReminders(session, invoice.id).catch(() => null);
}
