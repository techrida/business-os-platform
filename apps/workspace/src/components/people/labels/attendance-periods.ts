import type {
  AttendanceCorrectionKind,
  AttendanceCorrectionStatus,
  AttendancePeriodStatus,
  PeriodReopenScopeValue,
} from '@bos/contracts';

type LabelTone = 'neutral' | 'info' | 'success' | 'warning' | 'error';

export const ATTENDANCE_CORRECTION_STATUS_LABELS: Record<AttendanceCorrectionStatus, string> = {
  draft: 'Draft',
  submitted: 'Waiting for manager',
  manager_approved: 'Waiting for HR',
  approved: 'Approved',
  returned: 'Returned',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
};
export const ATTENDANCE_CORRECTION_STATUS_TONES: Record<AttendanceCorrectionStatus, LabelTone> = {
  draft: 'neutral',
  submitted: 'warning',
  manager_approved: 'warning',
  approved: 'success',
  returned: 'info',
  rejected: 'error',
  cancelled: 'neutral',
};
export const ATTENDANCE_CORRECTION_KIND_LABELS: Record<AttendanceCorrectionKind, string> = {
  missed_punch: 'Missed punch',
  wrong_time: 'Wrong time',
  remote_work: 'Worked remotely',
  on_duty: 'On duty elsewhere',
};
export const ATTENDANCE_PERIOD_STATUS_LABELS: Record<AttendancePeriodStatus, string> = {
  open: 'Open',
  locked: 'Locked',
};
export const PERIOD_REOPEN_SCOPE_LABELS: Record<PeriodReopenScopeValue, string> = {
  period_and_register: 'Attendance period and register',
  register_only: 'Register only',
};
