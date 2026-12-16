import type { PayrollInputExceptionCode, PayrollInputLineKind } from '@bos/contracts';

export const PAYROLL_LINE_KIND_LABEL: Readonly<Record<PayrollInputLineKind, string>> = {
  period_days: 'Days in period',
  working_days: 'Working days',
  present_days: 'Days present',
  paid_leave_days: 'Paid leave days',
  unpaid_leave_days: 'Unpaid leave days',
  absent_days: 'Days absent',
  late_minutes: 'Late minutes',
  overtime_minutes: 'Overtime minutes',
  worked_non_working_days: 'Non-working days worked',
  advance_recovery: 'Advance recovery',
  manual_deduction: 'Manual deduction',
  manual_addition: 'Manual addition',
  prior_period_adjustment: 'Earlier-period adjustment',
};
export const PAYROLL_SEVERITY_LABEL = { blocker: 'Blocker', warning: 'Warning' } as const;
export const PAYROLL_REGISTER_STATUS_LABEL = {
  draft: 'Draft',
  locked: 'Locked',
  superseded: 'Replaced',
} as const;
export const PAYROLL_MANUAL_STATUS_LABEL = {
  draft: 'Draft',
  approved: 'Approved',
  cancelled: 'Cancelled',
} as const;
export const PAYROLL_MANUAL_KIND_LABEL = { deduction: 'Deduction', addition: 'Addition' } as const;
export const PAYROLL_EXCEPTION_CODE_LABEL: Readonly<Record<PayrollInputExceptionCode, string>> = {
  attendance_incomplete: 'Attendance incomplete',
  pending_leave: 'Leave waiting for a decision',
  pending_correction: 'Correction waiting for a decision',
  unmapped_punches: 'Unmapped device punches',
  no_shift: 'No shift',
  no_join_date: 'No join date',
  calendar_unpublished: 'Holiday list not published',
  advance_overdue: 'Advance overdue',
};
/** A line kind Finance added later shows its raw key. */
export function lineKindLabel(kind: string): string {
  return Object.hasOwn(PAYROLL_LINE_KIND_LABEL, kind)
    ? PAYROLL_LINE_KIND_LABEL[kind as PayrollInputLineKind]
    : kind;
}
