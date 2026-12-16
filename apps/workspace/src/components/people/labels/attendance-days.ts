import type {
  AttendanceDayExceptionCode,
  AttendanceDayKind,
  AttendanceDayStatus,
  AttendanceExceptionKind,
} from '@bos/contracts';
import type { MonthGridTone } from '@/components/ui/month-grid';

export const ATTENDANCE_DAY_STATUS_LABELS: Readonly<Record<AttendanceDayStatus, string>> = {
  present: 'not implemented',
  half_day: 'not implemented',
  absent: 'not implemented',
  on_leave: 'not implemented',
  holiday: 'not implemented',
  weekend: 'not implemented',
  incomplete: 'not implemented',
};

export const ATTENDANCE_DAY_STATUS_SHORT: Readonly<Record<AttendanceDayStatus, string>> = {
  present: '?',
  half_day: '?',
  absent: '?',
  on_leave: '?',
  holiday: '?',
  weekend: '?',
  incomplete: '?',
};

export const ATTENDANCE_DAY_STATUS_TONES: Readonly<Record<AttendanceDayStatus, MonthGridTone>> = {
  present: 'neutral',
  half_day: 'neutral',
  absent: 'neutral',
  on_leave: 'neutral',
  holiday: 'neutral',
  weekend: 'neutral',
  incomplete: 'neutral',
};

export const ATTENDANCE_DAY_KIND_LABELS: Readonly<Record<AttendanceDayKind, string>> = {
  workday: 'not implemented',
  weekend: 'not implemented',
  holiday: 'not implemented',
};

export const ATTENDANCE_DAY_EXCEPTION_CODE_LABELS: Readonly<
  Record<AttendanceDayExceptionCode, string>
> = {
  missing_checkout: 'not implemented',
  late_beyond_grace: 'not implemented',
  absent_without_leave: 'not implemented',
  photo_missing: 'not implemented',
  no_shift: 'not implemented',
  calendar_unpublished: 'not implemented',
};

export const ATTENDANCE_EXCEPTION_KIND_LABELS: Readonly<Record<AttendanceExceptionKind, string>> = {
  missing_checkout: 'not implemented',
  late_beyond_grace: 'not implemented',
  absent_without_leave: 'not implemented',
  unmapped_punches: 'not implemented',
  punch_after_lock: 'not implemented',
  photo_missing: 'not implemented',
};
