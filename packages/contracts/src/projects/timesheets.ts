// Timesheets (US-210, US-211, D-P5-03, D-P5-11) and employee cost rates (D-P5-07).
//
// Time is recorded by hours, half days or full days; a day converts to hours with the organisation's workday hours
// (default 8.0, so a half day is 4.0). Approval is per entry in two stages: the line manager (the head of the
// employee's department) then the Project Manager, with the Operations Head taking a stage when the approvers
// collide or one would approve their own time (distinctApprovers). Cost rates are effective-dated rate cards that
// Finance and Management manage; the rate in force is frozen onto the entry on the final approval.
import { z } from 'zod';

import { CurrencySchema, DecimalString, RateString } from '../money.js';
import {
  decimalToHundredths,
  P5ExpectedVersionSchema,
  P5ReasonSchema,
  p5Date,
  p5DateTime,
  p5Id,
} from './common.js';

/** D-P5-03: the default length of a full working day, in hours. A half day is half of it. */
export const DEFAULT_WORKDAY_HOURS = '8.0' as const;

/** The organisation setting: hours in a full working day, from 1 to 24 in steps of a quarter hour or finer. */
export const WorkdayHoursSchema = z
  .string()
  .regex(/^\d{1,2}(\.\d{1,2})?$/)
  .refine((v) => Number(v) > 0 && Number(v) <= 24, 'A workday is more than 0 and at most 24 hours');

export const TIME_UNITS = ['hours', 'half_day', 'full_day'] as const;
export const TimeUnitSchema = z.enum(TIME_UNITS);
export type TimeUnit = z.infer<typeof TimeUnitSchema>;

/** `n / d` for non-negative integers, rounded half up (half away from zero, as Postgres rounds numeric). */
function divideHalfUp(n: bigint, d: bigint): bigint {
  return (n * 2n + d) / (d * 2n);
}

/**
 * Hours an entry stands for: its own hours, or half or all of the workday (D-P5-03). Two decimals, computed in
 * hundredths so it equals timesheet_entries_hours_check: a half day is round(workday_hours / 2, 2), so a workday of
 * 8.03 gives 4.02 and 7.05 gives 3.53 (floating point would give 4.01 and 3.52).
 */
export function entryHours(unit: TimeUnit, quantity: string, workdayHours: string): string {
  const q = decimalToHundredths(quantity);
  const day = decimalToHundredths(workdayHours);
  const perUnit = unit === 'hours' ? 100n : unit === 'half_day' ? divideHalfUp(day, 2n) : day;
  const hundredths = divideHalfUp(q * perUnit, 100n);
  return `${(hundredths / 100n).toString()}.${(hundredths % 100n).toString().padStart(2, '0')}`;
}

export const TIMESHEET_STATUSES = [
  'draft',
  'submitted',
  'line_manager_approved',
  'approved',
  'returned',
  'rejected',
] as const;
export const TimesheetStatusSchema = z.enum(TIMESHEET_STATUSES);
export type TimesheetStatus = z.infer<typeof TimesheetStatusSchema>;

/** A submitted entry is locked until it is returned or rejected (US-210). */
export function timesheetEntryEditable(status: TimesheetStatus): boolean {
  return status === 'draft' || status === 'returned';
}

/** Hours or days, positive, at most two decimals; a day count is a multiple of a half. */
const QuantitySchema = z.string().regex(/^\d{1,3}(\.\d{1,2})?$/);

export const TimesheetEntryInputSchema = z
  .strictObject({
    projectId: p5Id,
    workItemId: p5Id.nullable().optional(),
    workDate: p5Date,
    unit: TimeUnitSchema,
    quantity: QuantitySchema,
    billable: z.boolean(),
    description: z.string().trim().min(1).max(2000),
  })
  .refine((e) => Number(e.quantity) > 0, { path: ['quantity'], message: 'Enter more than zero' })
  .refine((e) => e.unit !== 'hours' || Number(e.quantity) <= 24, {
    path: ['quantity'],
    message: 'A day has at most 24 hours',
  })
  .refine((e) => e.unit === 'hours' || Number(e.quantity) === 1, {
    path: ['quantity'],
    message: 'Record one half day or one full day per entry',
  });
export type TimesheetEntryInput = z.infer<typeof TimesheetEntryInputSchema>;

export const CreateTimesheetEntryBodySchema = TimesheetEntryInputSchema;
export const UpdateTimesheetEntryBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
  entry: TimesheetEntryInputSchema,
});
export const SubmitTimesheetEntriesBodySchema = z.strictObject({
  entries: z
    .array(z.strictObject({ id: p5Id, expectedVersion: P5ExpectedVersionSchema }))
    .min(1)
    .max(200),
});

/**
 * Bulk approve from the inbox (D-P5-11): approval stays per entry, the inbox acts on many at once. Each item is the
 * entry's approval request and its version, so a stale click on one entry is refused without blocking the others.
 */
export const BulkTimesheetDecisionBodySchema = z
  .strictObject({
    decision: z.enum(['approve', 'return', 'reject']),
    comment: z.string().max(2000).optional(),
    items: z
      .array(z.strictObject({ approvalRequestId: p5Id, expectedVersion: P5ExpectedVersionSchema }))
      .min(1)
      .max(200),
  })
  .refine((b) => b.decision === 'approve' || (b.comment ?? '').trim().length > 0, {
    path: ['comment'],
    message: 'A return or rejection needs a reason',
  })
  .refine((b) => new Set(b.items.map((i) => i.approvalRequestId)).size === b.items.length, {
    path: ['items'],
    message: 'Each request appears once',
  });
export type BulkTimesheetDecisionBody = z.infer<typeof BulkTimesheetDecisionBodySchema>;

export const BulkTimesheetDecisionResultSchema = z.strictObject({
  results: z.array(
    z.strictObject({
      approvalRequestId: p5Id,
      outcome: z.enum(['done', 'stale', 'not_permitted', 'not_found']),
    }),
  ),
});

export const TimesheetEntryDtoSchema = z.strictObject({
  id: p5Id,
  userId: p5Id,
  projectId: p5Id,
  workItemId: p5Id.nullable(),
  workDate: p5Date,
  unit: TimeUnitSchema,
  quantity: z.string(),
  hours: z.string(),
  billable: z.boolean(),
  description: z.string(),
  status: TimesheetStatusSchema,
  approvalRequestId: p5Id.nullable(),
  /** Frozen on the final approval (D-P5-07). Present only for a caller holding `timesheet.cost.read`. */
  frozenCostRate: RateString.nullable().optional(),
  computedCost: DecimalString.nullable().optional(),
  version: z.number().int().min(1),
  updatedAt: p5DateTime,
});
export type TimesheetEntryDto = z.infer<typeof TimesheetEntryDtoSchema>;

/** The `timesheet_entry` workflow's facts. `departmentId` routes stage 1 to the head; `projectManagerUserId` stage 2. */
export const TimesheetApprovalFactsSchema = z.strictObject({
  departmentId: p5Id.nullable(),
  projectManagerUserId: p5Id,
  projectId: p5Id,
  hours: z.string(),
  billable: z.boolean(),
});
export type TimesheetApprovalFacts = z.infer<typeof TimesheetApprovalFactsSchema>;

// --- Employee cost rates (D-P5-07) ---

/** One rate card row: a person's cost from a date, until the next row's date. Rates are never negative. */
export const EmployeeCostRateInputSchema = z
  .strictObject({
    userId: p5Id,
    effectiveFrom: p5Date,
    currency: CurrencySchema,
    hourlyRate: RateString,
    /** Optional; when absent the day rate is the hourly rate times the workday hours. */
    dailyRate: RateString.nullable().optional(),
    note: z.string().max(500).optional(),
  })
  .refine((r) => Number(r.hourlyRate) > 0, {
    path: ['hourlyRate'],
    message: 'Enter a rate above zero',
  });
export type EmployeeCostRateInput = z.infer<typeof EmployeeCostRateInputSchema>;

/** A change to the rate card is a new row from a date; an existing row is never edited in place, only ended. */
export const CreateEmployeeCostRateBodySchema = EmployeeCostRateInputSchema;
export const EndEmployeeCostRateBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
  reason: P5ReasonSchema,
});

export const EmployeeCostRateDtoSchema = z.strictObject({
  id: p5Id,
  userId: p5Id,
  effectiveFrom: p5Date,
  effectiveTo: p5Date.nullable(),
  currency: CurrencySchema,
  hourlyRate: RateString,
  dailyRate: RateString.nullable(),
  version: z.number().int().min(1),
});
export type EmployeeCostRateDto = z.infer<typeof EmployeeCostRateDtoSchema>;

/**
 * The rate in force on `date`: the row with the latest `effectiveFrom` on or before it, unless ended before it.
 * Null when none applies. Pure; the API runs the same rule in SQL when it freezes the rate.
 */
export function rateInForce<R extends Pick<EmployeeCostRateDto, 'effectiveFrom' | 'effectiveTo'>>(
  rates: readonly R[],
  date: string,
): R | null {
  let best: R | null = null;
  for (const rate of rates) {
    if (rate.effectiveFrom > date) continue;
    if (rate.effectiveTo !== null && rate.effectiveTo < date) continue;
    if (best === null || rate.effectiveFrom > best.effectiveFrom) best = rate;
  }
  return best;
}
