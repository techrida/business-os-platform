// Fiscal years and periods (P7 unit F05). Routes: names/finance/api.md section 4.2.
import { z } from 'zod';

import { SecondPersonBodySchema } from '../finance/common.js';
import {
  FiscalPeriodStatusSchema,
  FiscalYearStatusSchema,
  LateDatePolicySchema,
} from '../posting/books.js';

const ver = z.number().int().min(1);
const instant = z.iso.datetime({ offset: true });

export const FiscalPeriodDtoSchema = z.strictObject({
  id: z.guid(),
  fiscalYearId: z.guid(),
  periodNo: z.number().int(),
  bsYear: z.number().int(),
  bsMonth: z.number().int(),
  name: z.string(),
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  status: FiscalPeriodStatusSchema,
  softClosedAt: instant.nullable(),
  softClosedBy: z.guid().nullable(),
  hardClosedAt: instant.nullable(),
  hardClosedBy: z.guid().nullable(),
  reopenRequestId: z.guid().nullable(),
  lastReopenReason: z.string().nullable(),
  version: z.number().int(),
  createdAt: instant,
  updatedAt: instant,
  /** Posting events dated in the period with no journal in the current generation; null while the books are in setup. */
  notPosted: z.number().int().nullable(),
});
export type FiscalPeriodDto = z.infer<typeof FiscalPeriodDtoSchema>;

export const FiscalYearDtoSchema = z.strictObject({
  id: z.guid(),
  label: z.string(),
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  status: FiscalYearStatusSchema,
  closedAt: instant.nullable(),
  closedBy: z.guid().nullable(),
  /** The journal of the current year close (F25); null while the year is open or before the poster has booked it. */
  closingJournalId: z.guid().nullable(),
  createdBy: z.guid().nullable(),
  version: z.number().int(),
  createdAt: instant,
  updatedAt: instant,
  periods: z.array(FiscalPeriodDtoSchema),
});
export type FiscalYearDto = z.infer<typeof FiscalYearDtoSchema>;

export const CreateFiscalYearBodySchema = z.strictObject({
  fiscalYear: z.string().regex(/^\d{4}\/\d{2}$/),
});
export type CreateFiscalYearBody = z.infer<typeof CreateFiscalYearBodySchema>;

export const ReopenPeriodBodySchema = z.strictObject({
  expectedVersion: ver,
  reason: z.string().trim().min(1).max(500),
});
export type ReopenPeriodBody = z.infer<typeof ReopenPeriodBodySchema>;

export const HardClosePeriodBodySchema = SecondPersonBodySchema;
export type HardClosePeriodBody = z.infer<typeof HardClosePeriodBodySchema>;

export const SetPeriodPolicyBodySchema = z.strictObject({
  expectedVersion: ver,
  lateDatePolicy: LateDatePolicySchema,
});
export type SetPeriodPolicyBody = z.infer<typeof SetPeriodPolicyBodySchema>;

export const PeriodPolicyDtoSchema = z.strictObject({
  lateDatePolicy: LateDatePolicySchema,
  version: z.number().int(),
});
export type PeriodPolicyDto = z.infer<typeof PeriodPolicyDtoSchema>;

/** The error body of every 409 PERIOD_CLOSED, as the API's error filter sends it (`{ error: ... }`). */
export const PeriodClosedErrorSchema = z.object({
  code: z.literal('PERIOD_CLOSED'),
  message: z.string(),
  details: z.object({ periodName: z.string(), accountingDate: z.iso.date() }),
});
export type PeriodClosedError = z.infer<typeof PeriodClosedErrorSchema>;

export const CloseCheckResultSchema = z.strictObject({
  ok: z.boolean(),
  blockers: z.number().int(),
  detail: z.string(),
  link: z.string().optional(),
  /** not_applicable (R-17): the check is installed but its feature is off; send it with ok: true, blockers: 0. */
  notApplicable: z.literal(true).optional(),
});
export type CloseCheckResult = z.infer<typeof CloseCheckResultSchema>;

export const PERIOD_CLOSE_ITEM_KEYS = [
  'unposted_events',
  'posting_exceptions',
  'pending_manual_journals',
  'bank_reconciliations',
  'ar_tie_out',
  'ap_tie_out',
  'vat_return_prepared',
  'payroll_run_locked',
  'depreciation_posted',
  'revaluation_posted',
  'inventory',
] as const;
export const PeriodCloseItemKeySchema = z.enum(PERIOD_CLOSE_ITEM_KEYS);
export type PeriodCloseItemKey = z.infer<typeof PeriodCloseItemKeySchema>;
