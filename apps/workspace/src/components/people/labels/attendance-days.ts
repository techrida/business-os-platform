import type {
  AttendanceDayExceptionCode,
  AttendanceDayKind,
  AttendanceDayStatus,
  AttendanceExceptionKind,
} from '@bos/contracts';
import type { MonthGridTone } from '@/components/ui/month-grid';

export const ATTENDANCE_DAY_STATUS_LABELS: Readonly<Record<AttendanceDayStatus, string>> = {
  present: 'Present',
  half_day: 'Half day',
  absent: 'Absent',
  on_leave: 'On leave',
  holiday: 'Holiday',
  weekend: 'Weekend',
  incomplete: 'Incomplete',
};

/** One or two letters for a register cell. The full label is the cell's accessible name. */
export const ATTENDANCE_DAY_STATUS_SHORT: Readonly<Record<AttendanceDayStatus, string>> = {
  present: 'P',
  half_day: 'HD',
  absent: 'A',
  on_leave: 'L',
  holiday: 'H',
  weekend: 'W',
  incomplete: 'I',
};

export const ATTENDANCE_DAY_STATUS_TONES: Readonly<Record<AttendanceDayStatus, MonthGridTone>> = {
  present: 'success',
  half_day: 'warning',
  absent: 'error',
  on_leave: 'info',
  holiday: 'neutral',
  weekend: 'disabled',
  incomplete: 'pending',
};

export const ATTENDANCE_DAY_KIND_LABELS: Readonly<Record<AttendanceDayKind, string>> = {
  workday: 'Working day',
  weekend: 'Weekend',
  holiday: 'Holiday',
};

export const ATTENDANCE_DAY_EXCEPTION_CODE_LABELS: Readonly<
  Record<AttendanceDayExceptionCode, string>
> = {
  missing_checkout: 'Missing check-out',
  late_beyond_grace: 'Late beyond grace',
  absent_without_leave: 'Absent without leave',
  photo_missing: 'Photo missing',
  no_shift: 'No shift',
  calendar_unpublished: 'Calendar unpublished',
};

export const ATTENDANCE_EXCEPTION_KIND_LABELS: Readonly<Record<AttendanceExceptionKind, string>> = {
  missing_checkout: 'Missing check-out',
  late_beyond_grace: 'Late beyond grace',
  absent_without_leave: 'Absent without leave',
  unmapped_punches: 'Unmapped punches',
  punch_after_lock: 'Punches after lock',
  photo_missing: 'Photo missing',
};
