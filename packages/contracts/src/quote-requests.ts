// Quote requests (RFQs, 0984): a customer's request for a quotation in the portal, and the staff side that
// reviews it and turns it into a normal quotation. The portal never sends a rate: the server snapshots a
// catalogue item's active price on write, and a custom item has none.
import { z } from 'zod';

import { CurrencySchema } from './money.js';
import { NonNegativeDecimalString, QuantityString } from './quotations.js';

export const QUOTE_REQUEST_STATUSES = ['requested', 'converted', 'dismissed'] as const;
export const QuoteRequestStatusSchema = z.enum(QUOTE_REQUEST_STATUSES);
export type QuoteRequestStatus = z.infer<typeof QuoteRequestStatusSchema>;

/** What the customer sees: Requested while staff has not answered, Quoted once a quotation exists. */
export const PORTAL_QUOTE_REQUEST_STATUSES = ['requested', 'quoted', 'dismissed'] as const;
export const PortalQuoteRequestStatusSchema = z.enum(PORTAL_QUOTE_REQUEST_STATUSES);
export type PortalQuoteRequestStatus = z.infer<typeof PortalQuoteRequestStatusSchema>;

/** One item of this customer's visible catalogue. Never carries an HS code or a standard cost. */
export const PortalQuoteRequestCatalogItemSchema = z.strictObject({
  id: z.guid(),
  code: z.string().min(1).max(40),
  name: z.string().min(1).max(200),
  unitName: z.string().min(1),
  unitPrice: NonNegativeDecimalString.nullable(),
  currencyCode: CurrencySchema,
});
export type PortalQuoteRequestCatalogItem = z.infer<typeof PortalQuoteRequestCatalogItemSchema>;

export const PortalQuoteRequestLineInputSchema = z.strictObject({
  catalogItemId: z.guid().nullable().optional(),
  itemName: z.string().trim().min(1).max(500),
  quantity: QuantityString,
  notes: z.string().trim().max(1000).nullable().optional(),
});
export type PortalQuoteRequestLineInput = z.infer<typeof PortalQuoteRequestLineInputSchema>;

/** `POST /v1/portal/quote-requests`. Strict: a client-supplied rate (or any other extra key) is refused. */
export const CreateQuoteRequestBodySchema = z.strictObject({
  notes: z.string().trim().max(4000).nullable().optional(),
  lines: z.array(PortalQuoteRequestLineInputSchema).min(1).max(200),
});
export type CreateQuoteRequestBody = z.infer<typeof CreateQuoteRequestBodySchema>;

/** `PATCH /v1/portal/quote-requests/:id`. Same strict shape as create: no client-supplied rate. */
export const UpdateQuoteRequestBodySchema = z.strictObject({
  notes: z.string().trim().max(4000).nullable().optional(),
  lines: z.array(PortalQuoteRequestLineInputSchema).min(1).max(200),
});
export type UpdateQuoteRequestBody = z.infer<typeof UpdateQuoteRequestBodySchema>;

export const PortalQuoteRequestLineSchema = z.strictObject({
  id: z.guid(),
  catalogItemId: z.guid().nullable(),
  itemName: z.string().min(1).max(500),
  quantity: QuantityString,
  unitPrice: NonNegativeDecimalString.nullable(),
  notes: z.string().nullable(),
});
export type PortalQuoteRequestLine = z.infer<typeof PortalQuoteRequestLineSchema>;

export const PortalQuoteRequestSchema = z.strictObject({
  id: z.guid(),
  requestNumber: z.string().min(1).max(40),
  status: PortalQuoteRequestStatusSchema,
  notes: z.string().nullable(),
  currencyCode: CurrencySchema,
  createdAt: z.iso.datetime({ offset: true }),
  lines: z.array(PortalQuoteRequestLineSchema),
});
export type PortalQuoteRequest = z.infer<typeof PortalQuoteRequestSchema>;

/** One row of the staff quote-request list. */
export const QuoteRequestListItemSchema = z.strictObject({
  id: z.guid(),
  requestNumber: z.string().min(1).max(40),
  customerId: z.guid(),
  customerName: z.string().min(1),
  status: QuoteRequestStatusSchema,
  notes: z.string().nullable(),
  currencyCode: CurrencySchema,
  convertedQuotationId: z.guid().nullable(),
  lineCount: z.number().int().min(0),
  createdAt: z.iso.datetime({ offset: true }),
});
export type QuoteRequestListItem = z.infer<typeof QuoteRequestListItemSchema>;

export const QuoteRequestLineSchema = z.strictObject({
  id: z.guid(),
  lineOrder: z.number().int().min(1),
  catalogItemId: z.guid().nullable(),
  itemName: z.string().min(1).max(500),
  quantity: QuantityString,
  unitPrice: NonNegativeDecimalString.nullable(),
  notes: z.string().nullable(),
});
export type QuoteRequestLine = z.infer<typeof QuoteRequestLineSchema>;

export const QuoteRequestDetailSchema = QuoteRequestListItemSchema.extend({
  lines: z.array(QuoteRequestLineSchema),
});
export type QuoteRequestDetail = z.infer<typeof QuoteRequestDetailSchema>;

/** `POST /v1/quote-requests/:id/mark-converted`: link the quotation the request became. */
export const MarkQuoteRequestConvertedBodySchema = z.strictObject({
  quotationId: z.guid(),
});
export type MarkQuoteRequestConvertedBody = z.infer<typeof MarkQuoteRequestConvertedBodySchema>;
