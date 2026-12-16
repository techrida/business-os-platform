import type { RegisterBuildInput, RegisterException, RegisterLine } from './types.js';

/** The line kinds this builder writes, in display and sort order (PAYROLL_INPUT_LINE_KINDS of tables.md 21). */
export const REGISTER_LINE_KINDS = [
  'period_days',
  'working_days',
  'present_days',
  'paid_leave_days',
  'unpaid_leave_days',
  'absent_days',
  'late_minutes',
  'overtime_minutes',
  'worked_non_working_days',
  'advance_recovery',
  'manual_deduction',
  'manual_addition',
  'prior_period_adjustment',
] as const;
export const REGISTER_EXCEPTION_CODES = [
  'attendance_incomplete',
  'pending_leave',
  'pending_correction',
  'unmapped_punches',
  'no_shift',
  'no_join_date',
  'calendar_unpublished',
  'advance_overdue',
] as const;
export const REGISTER_EXCEPTION_SEVERITY: Readonly<
  Record<(typeof REGISTER_EXCEPTION_CODES)[number], 'blocker' | 'warning'>
> = {
  attendance_incomplete: 'blocker',
  pending_leave: 'blocker',
  pending_correction: 'blocker',
  unmapped_punches: 'warning',
  no_shift: 'warning',
  no_join_date: 'blocker',
  calendar_unpublished: 'blocker',
  advance_overdue: 'warning',
};

export function buildRegisterLines(input: RegisterBuildInput): {
  lines: RegisterLine[];
  exceptions: RegisterException[];
} {
  void input;
  throw new Error('not implemented');
}

/** Calendar days from `from` to `to`, both inclusive (AD date strings); 0 when `to` is before `from`. */
export function daysInclusive(from: string, to: string): number {
  void from;
  void to;
  throw new Error('not implemented');
}
