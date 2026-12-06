// Contracts for invoice holds (unit C24, US-310): Finance or an Accountant puts an issued invoice on hold, as a dispute
// or a plain hold, and resolves it with a note. Routes: GET and POST /v1/receivables/invoices/:id/holds, POST
// /v1/receivables/invoice-holds/:id/resolve (both POSTs carry an Idempotency-Key header). The customer sees only
// `underReview` on the portal invoice views (invoicing.ts), never these fields.
import { z } from 'zod';

import { DecimalString } from './money.js';
import { PositiveDecimalString } from './receivables.js';

const isoDateTime = z.iso.datetime({ offset: true });
const text = (max: number) => z.string().trim().min(1).max(max);

export const INVOICE_HOLD_KINDS = ['dispute', 'on_hold'] as const;
export const InvoiceHoldKindSchema = z.enum(INVOICE_HOLD_KINDS);
export type InvoiceHoldKind = z.infer<typeof InvoiceHoldKindSchema>;

export const INVOICE_HOLD_STATUSES = ['open', 'resolved'] as const;
export const InvoiceHoldStatusSchema = z.enum(INVOICE_HOLD_STATUSES);
export type InvoiceHoldStatus = z.infer<typeof InvoiceHoldStatusSchema>;

/** `POST /v1/receivables/invoices/:id/holds`. `amountDisputed` is in the invoice's currency, above zero. */
export const OpenInvoiceHoldBodySchema = z.strictObject({
  kind: InvoiceHoldKindSchema,
  reason: text(1000),
  amountDisputed: PositiveDecimalString.optional(),
});
export type OpenInvoiceHoldBody = z.infer<typeof OpenInvoiceHoldBodySchema>;

/** `POST /v1/receivables/invoice-holds/:id/resolve`. */
export const ResolveInvoiceHoldBodySchema = z.strictObject({
  resolution: text(1000),
  expectedVersion: z.number().int().min(1),
});
export type ResolveInvoiceHoldBody = z.infer<typeof ResolveInvoiceHoldBodySchema>;

export const InvoiceHoldDtoSchema = z.object({
  id: z.guid(),
  invoiceId: z.guid(),
  kind: InvoiceHoldKindSchema,
  reason: z.string(),
  amountDisputed: DecimalString.nullable(),
  status: InvoiceHoldStatusSchema,
  openedByName: z.string(),
  openedAt: isoDateTime,
  resolvedByName: z.string().nullable(),
  resolvedAt: isoDateTime.nullable(),
  resolution: z.string().nullable(),
  version: z.number().int().min(1),
});
export type InvoiceHoldDto = z.infer<typeof InvoiceHoldDtoSchema>;
