// Period close checklist and year end (P7 unit F25). Routes: names/finance/api.md section 4.10.
import { z } from 'zod';

import {
  CloseCheckResultSchema,
  FiscalPeriodDtoSchema,
  PeriodCloseItemKeySchema,
} from './periods.js';

const ver = z.number().int().min(1);
const instant = z.iso.datetime({ offset: true });
const note = z.string().trim().min(1).max(500);

export const PERIOD_CLOSE_ITEM_STATES = ['open', 'done', 'waived'] as const;
export const PeriodCloseItemStateSchema = z.enum(PERIOD_CLOSE_ITEM_STATES);
export type PeriodCloseItemState = z.infer<typeof PeriodCloseItemStateSchema>;

export const PERIOD_CLOSE_CHECKLIST_STATUSES = ['open', 'complete'] as const;
export const PeriodCloseChecklistStatusSchema = z.enum(PERIOD_CLOSE_CHECKLIST_STATUSES);
export type PeriodCloseChecklistStatus = z.infer<typeof PeriodCloseChecklistStatusSchema>;

/** Items that can never be waived: a document missing from the books cannot be signed away. */
export const NOT_WAIVABLE_CLOSE_ITEM_KEYS = ['unposted_events', 'posting_exceptions'] as const;

/**
 * The two posting event types of the year end. recordPosting does not run the period check for them, and the poster
 * books them as journal_type 'closing', the only type trigger J4 lets into a hard-closed month.
 */
export const YEAR_CLOSE_EVENT_TYPES = ['finance.year.closed', 'finance.year.reopened'] as const;

export const CloseItemDtoSchema = z.strictObject({
  id: z.guid(),
  checklistId: z.guid(),
  key: PeriodCloseItemKeySchema,
  checkResult: CloseCheckResultSchema,
  blockerCount: z.number().int(),
  state: PeriodCloseItemStateSchema,
  signedBy: z.guid().nullable(),
  signedAt: instant.nullable(),
  note: z.string().nullable(),
  version: z.number().int(),
  createdAt: instant,
  updatedAt: instant,
  label: z.string(),
  waivable: z.boolean(),
  /** False when no close check is registered for the key: hard close is refused naming it, even when the item is waived (R-17). */
  checkInstalled: z.boolean(),
  signedByName: z.string().nullable(),
});
export type CloseItemDto = z.infer<typeof CloseItemDtoSchema>;

export const CloseChecklistDtoSchema = z.strictObject({
  id: z.guid(),
  fiscalPeriodId: z.guid(),
  status: PeriodCloseChecklistStatusSchema,
  version: z.number().int(),
  createdAt: instant,
  updatedAt: instant,
  period: FiscalPeriodDtoSchema,
  items: z.array(CloseItemDtoSchema),
  /** True when the period is soft closed, every key has an installed check, every item is done or waived, and every item that is not waived passes. */
  canHardClose: z.boolean(),
});
export type CloseChecklistDto = z.infer<typeof CloseChecklistDtoSchema>;

export const SignCloseItemBodySchema = z.strictObject({
  expectedVersion: ver,
  note: note.optional(),
});
export type SignCloseItemBody = z.infer<typeof SignCloseItemBodySchema>;

export const WaiveCloseItemBodySchema = z.strictObject({ expectedVersion: ver, note });
export type WaiveCloseItemBody = z.infer<typeof WaiveCloseItemBodySchema>;
