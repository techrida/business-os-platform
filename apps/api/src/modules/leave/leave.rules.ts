// Pure pieces of the leave module (P7 unit H11): the nine shipped leave types, the ledger kinds that make up the
// earned and taken columns, the BS period check, the error shapes and the DB-constraint-to-HTTP mapping. No I/O.
import { bsMonthOfDay, bsMonthRange } from '@bos/locale';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

import { pgError } from '../invoices/invoice-support';

export const DEFAULT_LEAVE_TYPES: readonly {
  key: string;
  name: string;
  paid: boolean;
  sensitive: boolean;
}[] = [
  { key: 'annual', name: 'Annual leave', paid: true, sensitive: false },
  { key: 'sick', name: 'Sick leave', paid: true, sensitive: true },
  { key: 'casual', name: 'Casual leave', paid: true, sensitive: false },
  { key: 'maternity', name: 'Maternity leave', paid: true, sensitive: true },
  { key: 'paternity', name: 'Paternity leave', paid: true, sensitive: true },
  { key: 'bereavement', name: 'Bereavement leave', paid: true, sensitive: true },
  { key: 'unpaid', name: 'Unpaid leave', paid: false, sensitive: false },
  { key: 'compensatory', name: 'Compensatory leave', paid: true, sensitive: false },
  { key: 'other', name: 'Other leave', paid: true, sensitive: false },
];
/** Accrued, for LeaveBalanceDto: these kinds add up to accruedDays. */
export const LEAVE_ACCRUED_KINDS = ['opening', 'accrual', 'carry_forward', 'comp_credit'] as const;
/** Taken, for LeaveBalanceDto: minus the sum of these kinds is takenDays. */
export const LEAVE_TAKEN_KINDS = ['taken', 'returned'] as const;

export const notFound = (what: string) =>
  new NotFoundException({ code: 'not_found', message: `${what} not found` });
export const conflict = (message: string) => new ConflictException({ code: 'conflict', message });
export const badRequest = (message: string) =>
  new BadRequestException({ code: 'bad_request', message });

/** '2026-12-07' -> 2026-12-07T00:00:00+05:45, for fiscalYearOf, which takes an instant. */
export function kathmanduMidnight(day: string): Date {
  return new Date(`${day}T00:00:00+05:45`);
}

/** The period kind of [start, end]: one whole BS month, or not. */
export function isBsMonth(start: string, end: string): boolean {
  try {
    const { bsYear, bsMonth } = bsMonthOfDay(start);
    const range = bsMonthRange(bsYear, bsMonth);
    return range.start === start && range.end === end;
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

export const leaveTypeKeyTaken = () =>
  new ConflictException({
    code: 'leave_type_key_taken',
    message: 'A leave type already has this key.',
  });
export const leavePolicyMissing = () =>
  new ConflictException({
    code: 'leave_policy_missing',
    message:
      'Add a rule in force today, with the days it earns, before activating this leave type.',
  });
export const leaveYearOverlap = () =>
  new ConflictException({
    code: 'leave_year_overlap',
    message: 'This leave year overlaps another one.',
  });
export const policyOverlap = () =>
  new ConflictException({
    code: 'assignment_overlap',
    message: 'This rule overlaps another rule of the same leave type.',
  });

/** The HTTP answer for a refusal by the leave tables' constraints, or null for any other error. */
export function leaveDbError(error: unknown): Error | null {
  const e = pgError(error);
  if (e === undefined) return null;
  if (e.code === '23505' && e.constraint === 'leave_types_tenant_org_key_unique')
    return leaveTypeKeyTaken();
  if (e.code === '23P01' && e.constraint === 'leave_type_policies_no_overlap')
    return policyOverlap();
  if (
    (e.code === '23P01' && e.constraint === 'leave_years_no_overlap') ||
    (e.code === '23505' && e.constraint === 'leave_years_tenant_org_label_unique')
  )
    return leaveYearOverlap();
  if (e.code === '23503') return badRequest('A linked record does not exist in this company.');
  if (e.code === '23514') return badRequest('The values break a rule of this record.');
  return null;
}
