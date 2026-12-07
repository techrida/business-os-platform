// Timesheets (US-210, US-211, D-P5-03, D-P5-11) and employee cost rates (D-P5-07).
//
// Time is recorded by hours, half days or full days; a day converts to hours with the organisation's workday hours
// (default 8.0, so a half day is 4.0). Approval is per entry in two stages: the line manager (the head of the
// employee's department) then the Project Manager, with the Operations Head taking a stage when the approvers
// collide or one would approve their own time (distinctApprovers). Cost rates are effective-dated rate cards that
// Finance and Management manage; the rate in force is frozen onto the entry on the final approval.
import { z } from 'zod';

import { limitOffset, multi } from '../list-query.js';
import { CurrencySchema, DecimalString, RateString } from '../money.js';
import {
  decimalToHundredths,
  P5ExpectedVersionSchema,
  P5ReasonSchema,
  p5Date,
  p5DateTime,
  p5Id,
} from './common.js';

export { timesheetEntryEditable } from '../constants/projects-timesheets.js';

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

/**
 * One outcome per request. `stale`: the request changed since the caller saw it (another version, or already
 * decided), reload it. `not_permitted`: the caller may not decide it now (not their step yet, not an approver, or
 * separation of duties). `refused`: the caller may decide it, but the decision was refused for a business reason
 * the caller can act on, said in `message` (for example no cost rate in force on the work date). `not_found`: no
 * timesheet approval request with that id in the acting entity.
 */
export const BULK_TIMESHEET_DECISION_OUTCOMES = [
  'done',
  'stale',
  'not_permitted',
  'refused',
  'not_found',
] as const;
export const BulkTimesheetDecisionResultSchema = z.strictObject({
  results: z.array(
    z.strictObject({
      approvalRequestId: p5Id,
      outcome: z.enum(BULK_TIMESHEET_DECISION_OUTCOMES),
      /** Present with `refused`: why, in words the approver can show. */
      message: z.string().max(500).optional(),
    }),
  ),
});
export type BulkTimesheetDecisionResult = z.infer<typeof BulkTimesheetDecisionResultSchema>;

/**
 * Query of `GET /v1/timesheets/entries`. `who: 'own'` (the default) lists the caller's entries; `all` needs
 * `timesheet.read` at `all` scope and lists every entry of the entity the other filters match.
 */
export const ListTimesheetEntriesQuerySchema = z.strictObject({
  who: z.enum(['own', 'all']).default('own'),
  projectId: p5Id.optional(),
  userId: p5Id.optional(),
  status: multi(TimesheetStatusSchema),
  from: p5Date.optional(),
  to: p5Date.optional(),
  ...limitOffset({ max: 200, fallback: 50 }),
});
export type ListTimesheetEntriesQuery = z.infer<typeof ListTimesheetEntriesQuerySchema>;

/** Query of `DELETE /v1/timesheets/entries/:id`: the version the caller saw, optional. */
export const DeleteTimesheetEntryQuerySchema = z.strictObject({
  expectedVersion: z.coerce.number().int().min(1).optional(),
});

/** The organisation's workday setting (D-P5-03). `version` is 0 while the default applies (no row yet). */
export const WorkdaySettingsDtoSchema = z.strictObject({
  workdayHours: z.string(),
  version: z.number().int().min(0),
});
export type WorkdaySettingsDto = z.infer<typeof WorkdaySettingsDtoSchema>;

/**
 * Set the workday. Without `expectedVersion` the setting is created or overwritten; with it, 409 when stale. 0 is the
 * version GET answers while the default applies: it saves only if nobody has saved the setting yet (409 otherwise).
 */
export const UpdateWorkdaySettingsBodySchema = z.strictObject({
  workdayHours: WorkdayHoursSchema,
  expectedVersion: z.number().int().min(0).optional(),
});
export type UpdateWorkdaySettingsBody = z.infer<typeof UpdateWorkdaySettingsBodySchema>;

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
  /**
   * Frozen on the final approval (D-P5-07): the currency of the rate card row in force on the work date, which the
   * cost and billable figures below are in. Present only for a caller holding `timesheet.cost.read`.
   */
  costCurrency: CurrencySchema.nullable().optional(),
  /** Frozen on the final approval (D-P5-07). Present only for a caller holding `timesheet.cost.read`. */
  frozenCostRate: RateString.nullable().optional(),
  computedCost: DecimalString.nullable().optional(),
  /**
   * Frozen on the final approval with the cost (0227): the rate card row's billable hourly rate, null when it has
   * none, and round(hours * rate, 2) for a billable entry or 0 for a non-billable one. Present only for a caller
   * holding `timesheet.cost.read`.
   */
  frozenBillableRate: RateString.nullable().optional(),
  computedBillableAmount: DecimalString.nullable().optional(),
  version: z.number().int().min(1),
  updatedAt: p5DateTime,
});
export type TimesheetEntryDto = z.infer<typeof TimesheetEntryDtoSchema>;

/**
 * The `timesheet_entry` workflow's facts. `departmentId` routes stage 1 of version 1 (department head);
 * `lineManagerUserId` routes stage 1 of version 2 (the reporting line, P7 H08; null when nobody qualifies, so the
 * step falls back to its roles); `projectManagerUserId` routes stage 2.
 */
export const TimesheetApprovalFactsSchema = z.strictObject({
  departmentId: p5Id.nullable(),
  lineManagerUserId: p5Id.nullable(),
  projectManagerUserId: p5Id,
  projectId: p5Id,
  hours: z.string(),
  billable: z.boolean(),
});
export type TimesheetApprovalFacts = z.infer<typeof TimesheetApprovalFactsSchema>;

// --- Employee cost rates (D-P5-07) ---

export const CostRatePersonDtoSchema = z.strictObject({
  userId: p5Id,
  displayName: z.string(),
  role: z.string().nullable(),
  /**
   * A hidden user (a service user, the first-instance admin): listed so their existing rate card stays reachable,
   * never offered in the person picker. Absent for everyone else.
   */
  hidden: z.literal(true).optional(),
});
export type CostRatePersonDto = z.infer<typeof CostRatePersonDtoSchema>;

/** A rate given and above zero; absent or null passes (the field is optional). */
const aboveZeroWhenGiven = (rate: string | null | undefined) =>
  rate === undefined || rate === null || Number(rate) > 0;

/**
 * One rate card row: a person's cost from a date, until the next row's date. The cost rates are above zero, as
 * employee_cost_rates_rates_check requires (hourly_rate > 0, daily_rate null or > 0). The billable hourly rate may be
 * zero (time billed at nothing), as employee_cost_rates_billable_rates_check allows; a billable day rate, when given,
 * is above zero like the cost day rate.
 */
export const EmployeeCostRateInputSchema = z
  .strictObject({
    userId: p5Id,
    effectiveFrom: p5Date,
    currency: CurrencySchema,
    hourlyRate: RateString,
    /** This daily rate is informational because final approval freezes the hourly cost rate and multiplies it by entry hours after converting days to hours. */
    dailyRate: RateString.nullable().optional(),
    /** The billable hourly rate is null or absent when no billable rate is set. */
    billableHourlyRate: RateString.nullable().optional(),
    /** This daily rate is informational because final approval freezes the billable hourly rate and multiplies it by entry hours after converting days to hours. */
    billableDailyRate: RateString.nullable().optional(),
    note: z.string().max(500).optional(),
  })
  .refine((r) => Number(r.hourlyRate) > 0, {
    path: ['hourlyRate'],
    message: 'Enter a rate above zero',
  })
  .refine((r) => aboveZeroWhenGiven(r.dailyRate), {
    path: ['dailyRate'],
    message: 'Enter a day rate above zero, or leave it out',
  })
  .refine((r) => aboveZeroWhenGiven(r.billableDailyRate), {
    path: ['billableDailyRate'],
    message: 'Enter a billable day rate above zero, or leave it out',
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
  billableHourlyRate: RateString.nullable(),
  billableDailyRate: RateString.nullable(),
  version: z.number().int().min(1),
});
export type EmployeeCostRateDto = z.infer<typeof EmployeeCostRateDtoSchema>;

/**
 * A project's labour rollup (US-211, D-P5-07), read in one snapshot: hours by approval state and, for a caller
 * holding `project.cost.read`, the approved labour cost and billable amount per currency. Pending hours are those
 * submitted or approved by the line manager only. Unpriced billable hours are approved billable hours whose rate card
 * row had no billable rate: they are in `billableHours` but earn nothing in any `billableAmount`, so a reader can
 * tell missing revenue from zero revenue.
 */
export const ProjectLabourRollupDtoSchema = z.strictObject({
  projectId: p5Id,
  approvedHours: DecimalString,
  billableHours: DecimalString,
  nonBillableHours: DecimalString,
  /**
   * Present only with `project.cost.read`, like `currencies`: it tells whose rate card row has no billable rate.
   */
  unpricedBillableHours: DecimalString.optional(),
  pendingHours: DecimalString,
  /** Present only with `project.cost.read`. One row per currency the frozen rates are in. */
  currencies: z
    .array(
      z.strictObject({
        currency: CurrencySchema,
        labourCost: DecimalString,
        /** The priced billable entries only: the hours in `unpricedBillableHours` add nothing here. */
        billableAmount: DecimalString,
        unpricedBillableHours: DecimalString,
      }),
    )
    .optional(),
  /**
   * The approved budget, for a caller whose `project.budget.read` reaches the project: `budgetTotal` null when none
   * is approved. Empty for anyone else.
   */
  budget: z.strictObject({
    budgetTotal: DecimalString.nullable().optional(),
    budgetCurrency: CurrencySchema.optional(),
  }),
});
export type ProjectLabourRollupDto = z.infer<typeof ProjectLabourRollupDtoSchema>;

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
