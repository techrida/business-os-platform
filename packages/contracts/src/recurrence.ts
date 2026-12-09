import { z } from 'zod';

import { DecimalString } from './money.js';

/** The five schedule line statuses, as SCHEDULE_LINE_STATUSES of sales.ts (not imported: sales.ts imports this file). */
const RECURRENCE_LINE_STATUSES = [
  'planned',
  'billable',
  'drafted',
  'invoiced',
  'cancelled',
] as const;

const guid = z.guid();
const isoDate = z.iso.date();
const isoDateTime = z.iso.datetime({ offset: true });
const text = (max: number) => z.string().trim().min(1).max(max);
const expectedVersion = z.number().int().min(1);
/** A positive amount with at most 2 decimals. */
const money = DecimalString.refine(
  (v) => /^\d{1,16}(\.\d{1,2})?$/.test(v) && Number(v) > 0,
  'a positive amount with at most 2 decimals',
);

export const RECURRENCE_FREQUENCIES = ['monthly', 'quarterly', 'half_yearly', 'yearly'] as const;
export const RecurrenceFrequencySchema = z.enum(RECURRENCE_FREQUENCIES);
export type RecurrenceFrequency = z.infer<typeof RecurrenceFrequencySchema>;
export const RECURRENCE_CALENDARS = ['bs', 'ad'] as const;
export const RecurrenceCalendarSchema = z.enum(RECURRENCE_CALENDARS);
export type RecurrenceCalendar = z.infer<typeof RecurrenceCalendarSchema>;
export const RECURRENCE_BILL_TIMINGS = ['advance', 'arrears'] as const;
export const RecurrenceBillTimingSchema = z.enum(RECURRENCE_BILL_TIMINGS);
export type RecurrenceBillTiming = z.infer<typeof RecurrenceBillTimingSchema>;
export const RECURRENCE_RENEWAL_MODES = ['none', 'notify', 'extend'] as const;
export const RecurrenceRenewalModeSchema = z.enum(RECURRENCE_RENEWAL_MODES);
export type RecurrenceRenewalMode = z.infer<typeof RecurrenceRenewalModeSchema>;
export const RECURRENCE_STATUSES = ['active', 'ended'] as const;
export const RecurrenceStatusSchema = z.enum(RECURRENCE_STATUSES);
export type RecurrenceStatus = z.infer<typeof RecurrenceStatusSchema>;

/** The recurrence box (quotation content and `PUT /v1/sales-orders/:id/recurrence`). `periodAmount` is pre-VAT. */
export const RecurrenceInputSchema = z.strictObject({
  frequency: RecurrenceFrequencySchema,
  calendar: RecurrenceCalendarSchema,
  billTiming: RecurrenceBillTimingSchema,
  periodAmount: money,
  termPeriods: z.number().int().min(1).max(60),
  firstPeriodStart: isoDate,
  renewalMode: RecurrenceRenewalModeSchema.default('notify'),
  renewalNoticeDays: z.number().int().min(0).max(365).default(30),
});
export type RecurrenceInput = z.infer<typeof RecurrenceInputSchema>;

export const RenewRecurrenceBodySchema = z.strictObject({
  termPeriods: z.number().int().min(1).max(60),
  expectedVersion,
});
export type RenewRecurrenceBody = z.infer<typeof RenewRecurrenceBodySchema>;

export const EndRecurrenceBodySchema = z.strictObject({ reason: text(1000), expectedVersion });
export type EndRecurrenceBody = z.infer<typeof EndRecurrenceBodySchema>;

export const RecurrencePeriodSchema = z.object({
  scheduleLineId: guid,
  seq: z.number().int().min(1),
  periodStart: isoDate,
  periodEnd: isoDate,
  plannedDate: isoDate,
  /** VAT-inclusive, as the schedule line. */
  amount: DecimalString,
  status: z.enum(RECURRENCE_LINE_STATUSES),
});
export type RecurrencePeriod = z.infer<typeof RecurrencePeriodSchema>;

export const RecurrenceDtoSchema = z.object({
  id: guid,
  frequency: RecurrenceFrequencySchema,
  calendar: RecurrenceCalendarSchema,
  billTiming: RecurrenceBillTimingSchema,
  periodAmount: DecimalString,
  termPeriods: z.number().int(),
  firstPeriodStart: isoDate,
  renewalMode: RecurrenceRenewalModeSchema,
  renewalNoticeDays: z.number().int(),
  status: RecurrenceStatusSchema,
  endedAt: isoDateTime.nullable(),
  endReason: z.string().nullable(),
  /** The day the renewal notice is due; null when renewalMode is none or the recurrence ended. */
  renewalDueOn: isoDate.nullable(),
  /** Every dated line of the order, oldest first (all terms). */
  periods: z.array(RecurrencePeriodSchema),
  version: z.number().int().min(1),
});
export type RecurrenceDto = z.infer<typeof RecurrenceDtoSchema>;
