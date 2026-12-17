// Screen words of leave setup (P7 unit H11; names/people/ui.md section 5). Pure: no I/O.
import type {
  LeaveAccrualMethod,
  LeaveBalanceEntryKind,
  LeaveTypeStatus,
  LeaveYearBasis,
  LeaveRequestStatus,
} from '@bos/contracts';
import { BS_MONTH_NAMES_EN, bsMonthOfDay } from '@bos/locale';

export const LEAVE_TYPE_STATUS_LABELS: Readonly<Record<LeaveTypeStatus, string>> = {
  draft: 'Draft',
  active: 'Active',
  retired: 'Retired',
};

export const LEAVE_REQUEST_STATUS_LABELS: Readonly<Record<LeaveRequestStatus, string>> = {
  draft: 'Draft',
  submitted: 'Waiting for manager',
  manager_approved: 'Waiting for HR',
  approved: 'Approved',
  returned: 'Returned',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
  cancel_requested: 'Cancellation asked',
};
export const LEAVE_DAY_PART_LABELS = {
  full: 'Full day',
  first_half: 'First half',
  second_half: 'Second half',
} as const;
export const PAPER_NOT_STORED = 'Show the paper to HR. No file is stored.';
export const CALENDAR_NOT_PUBLISHED = 'calendar not published';
export function workingDaysText(days: string): string {
  const n = Number(days);
  return n === 1 ? '1 working day' : `${n} working days`;
}
export const LEAVE_BLOCKER_TEXT: Readonly<Record<string, string>> = {
  leave_type_not_active: 'This leave type is not open for requests.',
  leave_not_eligible: 'This leave type does not apply to you.',
  leave_half_day_not_allowed: 'This leave type does not allow half days.',
  leave_too_long: 'This is longer than this leave type allows in one go.',
  leave_overlap: 'These dates overlap another leave request.',
  leave_balance_short: 'There are not enough days left for this leave.',
};
/** Badge tones of the type statuses. */
export const LEAVE_TYPE_STATUS_TONES: Readonly<
  Record<LeaveTypeStatus, 'success' | 'neutral' | 'disabled'>
> = { draft: 'neutral', active: 'success', retired: 'disabled' };
export const LEAVE_ACCRUAL_METHOD_LABELS: Readonly<Record<LeaveAccrualMethod, string>> = {
  none: 'No accrual',
  upfront_yearly: 'All at the start of the year',
  monthly: 'Each BS month',
};
export const LEAVE_YEAR_BASIS_LABELS: Readonly<Record<LeaveYearBasis, string>> = {
  fiscal_year: 'Fiscal year (Shrawan to Asar)',
  bs_calendar_year: 'BS calendar year (Baisakh to Chaitra)',
};
export const LEAVE_ENTRY_KIND_LABELS: Readonly<Record<LeaveBalanceEntryKind, string>> = {
  opening: 'Opening balance',
  accrual: 'Accrual',
  taken: 'Leave taken',
  returned: 'Leave returned',
  carry_forward: 'Carried forward',
  expiry: 'Expired',
  adjustment: 'Adjustment',
  comp_credit: 'Compensatory credit',
};
export const LEAVE_SOURCE_LABELS: Readonly<
  Record<'leave_request' | 'leave_accrual_run' | 'leave_year' | 'manual', string>
> = {
  leave_request: 'Leave request',
  leave_accrual_run: 'Accrual run',
  leave_year: 'Leave year',
  manual: 'HR',
};
export const DEFAULT_PLEASE_CONFIRM = 'Default, please confirm';
export const NOT_CONFIRMED = 'Not confirmed';
export const KEY_TAKEN = 'A leave type already has this key.';

/** '1.50' -> '1.5 days'; '1.00' -> '1 day'; '-2.00' -> '-2 days'. */
export function daysText(days: string): string {
  const n = Number(days);
  return Math.abs(n) === 1 ? `${n} day` : `${n} days`;
}

/** BS month label for an AD day: 'Mangsir 2083' (BS_MONTH_NAMES_EN of @bos/locale with bsMonthOfDay). */
export function bsMonthLabel(day: string): string {
  const { bsYear, bsMonth } = bsMonthOfDay(day);
  return `${BS_MONTH_NAMES_EN[bsMonth - 1]} ${bsYear}`;
}
