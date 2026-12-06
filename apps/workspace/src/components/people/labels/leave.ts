// Screen words of leave setup (P7 unit H11; names/people/ui.md section 5). Pure: no I/O.
import type {
  LeaveAccrualMethod,
  LeaveBalanceEntryKind,
  LeaveTypeStatus,
  LeaveYearBasis,
} from '@bos/contracts';
import { BS_MONTH_NAMES_EN, bsMonthOfDay } from '@bos/locale';

export const LEAVE_TYPE_STATUS_LABELS: Readonly<Record<LeaveTypeStatus, string>> = {
  draft: 'Draft',
  active: 'Active',
  retired: 'Retired',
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
