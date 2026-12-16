// Opening balances and the opening receivables and payables import (P7 unit F33). Routes: names/finance/api.md 4.9.
import { z } from 'zod';

import { DecimalString } from '../money.js';
import { ManualJournalDtoSchema, ManualJournalLineInputSchema } from './manual-journals.js';

const text = (max: number) => z.string().trim().min(1).max(max);

/** Header of the opening items CSV, in this order (header row required). */
export const OPENING_ITEM_CSV_COLUMNS = [
  'side',
  'party_code',
  'document_number',
  'document_date',
  'due_date',
  'currency',
  'amount',
  'fx_rate',
] as const;
export const OPENING_ITEM_MAX_ROWS = 2000;
export const OPENING_IMPORT_EXPIRY_DAYS = 7;

/** Event types that may be dated the opening date (the day before the books start) and still post. */
export const OPENING_POSTING_EVENT_TYPES = ['finance.opening_item.recorded'] as const;
/** The manual journal event; it posts on the opening date only for a journal of kind 'opening' (R-18). */
export const OPENING_JOURNAL_EVENT_TYPE = 'finance.manual_journal.posted';

/** 'YYYY-MM-DD' of the day before day (calendar arithmetic in UTC; no time zone involved). */
export function dayBefore(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * True when an event of eventType dated accountingDate posts although the books start on booksStartDate.
 * manualJournalKind: the kind of the manual journal behind an OPENING_JOURNAL_EVENT_TYPE event, else null.
 */
export function postsAsOpening(
  eventType: string,
  accountingDate: string,
  booksStartDate: string,
  manualJournalKind: string | null,
): boolean {
  if (accountingDate !== dayBefore(booksStartDate)) return false;
  if ((OPENING_POSTING_EVENT_TYPES as readonly string[]).includes(eventType)) return true;
  return eventType === OPENING_JOURNAL_EVENT_TYPE && manualJournalKind === 'opening';
}

export const CreateOpeningJournalBodySchema = z.strictObject({
  memo: text(500),
  lines: z.array(ManualJournalLineInputSchema).min(2).max(500),
});
export type CreateOpeningJournalBody = z.infer<typeof CreateOpeningJournalBodySchema>;

export const OpeningItemPreviewQuerySchema = z.strictObject({
  filename: z.string().trim().min(1).max(200),
});

export const OPENING_ITEM_IMPORT_STATUSES = ['previewed', 'committed', 'expired'] as const;
export const OpeningItemImportStatusSchema = z.enum(OPENING_ITEM_IMPORT_STATUSES);

export const OpeningItemRowSchema = z.strictObject({
  line: z.number().int(),
  /** The source_id of the open item this row opens (set at preview; used at commit). */
  itemId: z.guid(),
  side: z.enum(['receivable', 'payable']),
  partyCode: z.string(),
  partyId: z.guid().nullable(),
  documentNumber: z.string(),
  documentDate: z.string(),
  dueDate: z.string().nullable(),
  currency: z.string(),
  amount: z.string(),
  fxRate: z.string().nullable(),
  amountNpr: z.string().nullable(),
  status: z.enum(['valid', 'error', 'duplicate']),
  errors: z.array(z.string()),
});
export type OpeningItemRow = z.infer<typeof OpeningItemRowSchema>;

export const OpeningItemImportDtoSchema = z.strictObject({
  id: z.guid(),
  status: OpeningItemImportStatusSchema,
  fileName: z.string(),
  rowCount: z.number().int(),
  validCount: z.number().int(),
  errorCount: z.number().int(),
  rows: z.array(OpeningItemRowSchema),
  createdBy: z.guid(),
  createdAt: z.iso.datetime({ offset: true }),
  committedBy: z.guid().nullable(),
  committedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type OpeningItemImportDto = z.infer<typeof OpeningItemImportDtoSchema>;

export const OpeningStatusDtoSchema = z.strictObject({
  booksStartDate: z.iso.date().nullable(),
  openingJournal: ManualJournalDtoSchema.nullable(),
  receivablesNpr: DecimalString,
  payablesNpr: DecimalString,
  customerAdvancesNpr: DecimalString,
  vendorAdvancesNpr: DecimalString,
  controlDifferenceArNpr: DecimalString,
  controlDifferenceApNpr: DecimalString,
  lastImport: OpeningItemImportDtoSchema.nullable(),
});
export type OpeningStatusDto = z.infer<typeof OpeningStatusDtoSchema>;
