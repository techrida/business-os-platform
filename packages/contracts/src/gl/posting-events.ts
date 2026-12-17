// The stored posting events a person may pick to preview (P7 unit F34). Route: GET /v1/gl/posting-events.
import { z } from 'zod';

export const PostingEventPickQuerySchema = z.strictObject({
  eventType: z.string().min(1).max(80),
  q: z.string().trim().max(60).optional(),
});
export type PostingEventPickQuery = z.infer<typeof PostingEventPickQuerySchema>;

export const PostingEventPickDtoSchema = z.strictObject({
  id: z.guid(),
  eventType: z.string(),
  sourceType: z.string(),
  sourceId: z.guid(),
  /** payload.documentNumber (new events), else payload.number (as-built invoices and notes), else null. */
  documentNumber: z.string().nullable(),
  /** posting_events.accounting_date, else the Kathmandu day of created_at. */
  accountingDate: z.iso.date(),
  createdAt: z.iso.datetime({ offset: true }),
});
export type PostingEventPickDto = z.infer<typeof PostingEventPickDtoSchema>;

/** The most rows the picker returns, newest first. */
export const POSTING_EVENT_PICK_LIMIT = 25;
