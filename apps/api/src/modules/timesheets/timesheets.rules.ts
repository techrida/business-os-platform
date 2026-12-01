// Pure pieces of the timesheets module (US-210, US-211, D-P5-03, D-P5-07, D-P5-11): DTO mapping with cost
// redaction, the error shapes, the DB-constraint-to-HTTP mapping and the one query shape the contracts leave out.
// No I/O.
import { type EmployeeCostRateDto, type TimesheetEntryDto } from '@bos/contracts';
import { employeeCostRates, timesheetEntries } from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { z } from 'zod';

import { pgErrorCode } from '../../platform/db/busy';

export type TimesheetEntryRow = typeof timesheetEntries.$inferSelect;
export type CostRateRow = typeof employeeCostRates.$inferSelect;

export const TIMESHEET_ENTRY_AUDIT_ENTITY = 'timesheet_entries';
export const COST_RATE_AUDIT_ENTITY = 'employee_cost_rates';
export const PROJECT_SETTINGS_AUDIT_ENTITY = 'project_settings';

/**
 * Project statuses time may be logged on: the working ones. A plain membership set, not a map over today's status
 * union: P5-U3's 0226 adds awaiting_customer, uat and cancelled, and anything not listed here is refused.
 */
export const LOGGABLE_PROJECT_STATUSES: ReadonlySet<string> = new Set([
  'active',
  'on_hold',
  'awaiting_customer',
  'uat',
]);

/** The workday when the entity has no project_settings row (D-P5-03; the column default). */
export const DEFAULT_WORKDAY = '8.00';

export const notFound = (what: string) =>
  new NotFoundException({ code: 'not_found', message: `${what} not found` });
export const conflict = (message: string) => new ConflictException({ code: 'conflict', message });
export const badRequest = (message: string) =>
  new BadRequestException({ code: 'bad_request', message });
export const forbidden = (message: string) =>
  new ForbiddenException({ code: 'forbidden', reason: 'no_permission', message });
/** The engine's separation-of-duties shape (ApprovalsService.act), so a client handles both the same way. */
export const separationOfDuties = (message: string) =>
  new ForbiddenException({ code: 'forbidden', reason: 'separation_of_duties', message });
export const staleVersion = () =>
  conflict('This record was changed by someone else; reload it and try again');
export const noRateInForce = (workDate: string) =>
  conflict(
    `No cost rate is in force for this person on ${workDate}. Finance must add a cost rate for that person and date before the entry can be approved.`,
  );

/** The pg error's SQLSTATE and constraint name, also through drizzle's wrapper. */
function pgConstraintOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof current !== 'object' || current === null) return undefined;
    const { constraint, cause } = current as { constraint?: unknown; cause?: unknown };
    if (typeof constraint === 'string') return constraint;
    current = cause;
  }
  return undefined;
}

/**
 * The HTTP answer for a refusal by the timesheet_entries or employee_cost_rates constraints and guard, or undefined
 * for any other error (which then propagates unchanged). The API checks each rule first; these are the backstop for
 * a race or a path the API did not foresee, so the client still gets a clean 403/409 instead of a 500.
 */
export function timesheetDbError(error: unknown): HttpException | undefined {
  if (error instanceof HttpException) return undefined;
  const code = pgErrorCode(error);
  const constraint = pgConstraintOf(error);
  if (code === '23505' && constraint === 'employee_cost_rates_tenant_org_user_from_unique') {
    return conflict('This person already has a cost rate from that date');
  }
  if (code !== '23514' || constraint === undefined) return undefined;
  switch (constraint) {
    case 'timesheet_entries_approvers_check':
      return separationOfDuties(
        'The two approvals of a timesheet entry need two different people, neither of them its own',
      );
    case 'timesheet_entries_transition_check':
      return conflict('The timesheet entry cannot move to that status from its current one');
    case 'timesheet_entries_locked_check':
      return conflict(
        'A submitted timesheet entry is locked; only a draft or returned entry can be changed',
      );
    case 'timesheet_entries_immutable_check':
      return conflict('An approved timesheet entry never changes');
    case 'timesheet_entries_cost_rate_check':
      return conflict(
        'The cost rate in force on the work date changed; reload and approve the entry again',
      );
    case 'employee_cost_rates_dates_check':
      return conflict('A cost rate cannot end before it starts');
    case 'employee_cost_rates_rates_check':
      return badRequest('The hourly rate, and the day rate when given, must be above zero');
    case 'employee_cost_rates_billable_rates_check':
      return badRequest('A billable rate cannot be negative');
    default:
      return undefined;
  }
}

/** Rethrows `error` as its clean HTTP answer when it is a known constraint refusal. */
export function rethrowTimesheetDbError(error: unknown): never {
  throw timesheetDbError(error) ?? error;
}

/**
 * The entry as the API returns it. The frozen cost currency, cost and billable figures only for `timesheet.cost.read`
 * holders.
 */
export function toEntryDto(row: TimesheetEntryRow, withCost: boolean): TimesheetEntryDto {
  const dto: TimesheetEntryDto = {
    id: row.id,
    userId: row.userId,
    projectId: row.projectId,
    workItemId: row.workItemId,
    workDate: row.workDate,
    unit: row.unit,
    quantity: row.quantity,
    hours: row.hours,
    billable: row.billable,
    description: row.description,
    status: row.status,
    approvalRequestId: row.approvalRequestId,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
  };
  if (!withCost) return dto;
  return {
    ...dto,
    costCurrency: row.costCurrency,
    frozenCostRate: row.frozenCostRate,
    computedCost: row.computedCost,
    frozenBillableRate: row.frozenBillableRate,
    computedBillableAmount: row.computedBillableAmount,
  };
}

export function toCostRateDto(row: CostRateRow): EmployeeCostRateDto {
  return {
    id: row.id,
    userId: row.userId,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    currency: row.currency,
    hourlyRate: row.hourlyRate,
    dailyRate: row.dailyRate,
    billableHourlyRate: row.billableHourlyRate,
    billableDailyRate: row.billableDailyRate,
    version: row.version,
  };
}

/** GET cost rates: one person's rate card. The workday and entry-list shapes are in the contracts. */
export const ListCostRatesQuerySchema = z.strictObject({ userId: z.guid() });
