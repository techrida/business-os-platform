import { z } from 'zod';

import { limitOffset, multi } from '../list-query.js';
import { AttendanceCheckinDtoSchema } from './attendance-checkins.js';
import {
  BsMonthKeySchema,
  EmployeeRefDtoSchema,
  peopleDate,
  peopleDateTime,
  peopleId,
} from './common.js';

export const ATTENDANCE_DAY_KINDS = ['workday', 'weekend', 'holiday'] as const;
export const AttendanceDayKindSchema = z.enum(ATTENDANCE_DAY_KINDS);
export type AttendanceDayKind = z.infer<typeof AttendanceDayKindSchema>;

export const ATTENDANCE_DAY_STATUSES = [
  'present',
  'half_day',
  'absent',
  'on_leave',
  'holiday',
  'weekend',
  'incomplete',
] as const;
export const AttendanceDayStatusSchema = z.enum(ATTENDANCE_DAY_STATUSES);
export type AttendanceDayStatus = z.infer<typeof AttendanceDayStatusSchema>;

export const ATTENDANCE_DAY_EXCEPTION_CODES = [
  'missing_checkout',
  'late_beyond_grace',
  'absent_without_leave',
  'photo_missing',
  'no_shift',
  'calendar_unpublished',
] as const;
export const AttendanceDayExceptionCodeSchema = z.enum(ATTENDANCE_DAY_EXCEPTION_CODES);
export type AttendanceDayExceptionCode = z.infer<typeof AttendanceDayExceptionCodeSchema>;

export const ATTENDANCE_RECALC_REASONS = [
  'import',
  'mapping',
  'checkin',
  'correction',
  'leave',
  'shift',
  'calendar',
  'manual',
  'first_run',
] as const;
export const AttendanceRecalcReasonSchema = z.enum(ATTENDANCE_RECALC_REASONS);
export type AttendanceRecalcReason = z.infer<typeof AttendanceRecalcReasonSchema>;

/** One element of attendance_days.sources. Never a coordinate or a photo id. */
export const AttendanceDaySourceSchema = z.strictObject({
  kind: z.enum(['device_punch', 'web_checkin', 'correction', 'leave']),
  id: peopleId,
  at: peopleDateTime.nullable(),
  direction: z.enum(['in', 'out']).nullable(),
  label: z.string(),
});
export type AttendanceDaySource = z.infer<typeof AttendanceDaySourceSchema>;

/** Longest range of one days list or one recalculation. */
export const ATTENDANCE_DAYS_MAX_RANGE_DAYS = 62;

export const ListAttendanceDaysQuerySchema = z.strictObject({
  view: z.enum(['mine', 'team', 'all']).optional(),
  employeeId: peopleId.optional(),
  from: peopleDate,
  to: peopleDate,
  status: multi(AttendanceDayStatusSchema).optional(),
  ...limitOffset({ max: 500, fallback: 100 }),
});
export type ListAttendanceDaysQuery = z.infer<typeof ListAttendanceDaysQuerySchema>;

/** The detail route takes an employee record id in the path and the calendar date in the query (R-78). */
export const AttendanceDayDetailQuerySchema = z.strictObject({ date: peopleDate });
export type AttendanceDayDetailQuery = z.infer<typeof AttendanceDayDetailQuerySchema>;

export const AttendanceDayDtoSchema = z.strictObject({
  id: peopleId,
  employeeId: peopleId,
  workDate: peopleDate,
  dayKind: AttendanceDayKindSchema,
  shiftId: peopleId.nullable(),
  firstIn: peopleDateTime.nullable(),
  lastOut: peopleDateTime.nullable(),
  workedMinutes: z.number().int(),
  lateMinutes: z.number().int(),
  earlyMinutes: z.number().int(),
  overtimeMinutes: z.number().int(),
  status: AttendanceDayStatusSchema,
  leaveRequestId: peopleId.nullable(),
  exceptionCodes: z.array(AttendanceDayExceptionCodeSchema),
  calcVersion: z.number().int(),
  computedAt: peopleDateTime,
  periodId: peopleId.nullable(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  employee: EmployeeRefDtoSchema,
  locked: z.boolean(),
});
export type AttendanceDayDto = z.infer<typeof AttendanceDayDtoSchema>;

export const AttendanceDayDetailDtoSchema = AttendanceDayDtoSchema.extend({
  sources: z.array(AttendanceDaySourceSchema),
  checkins: z.array(AttendanceCheckinDtoSchema),
  rawPunches: z
    .array(
      z.strictObject({
        id: peopleId,
        punchedAt: peopleDateTime,
        deviceName: z.string(),
        punchType: z.string().nullable(),
      }),
    )
    .optional(),
  corrections: z.array(z.strictObject({ id: peopleId, number: z.string(), status: z.string() })),
});
export type AttendanceDayDetailDto = z.infer<typeof AttendanceDayDetailDtoSchema>;

export const RecalculateAttendanceBodySchema = z.strictObject({
  from: peopleDate,
  to: peopleDate,
  employeeIds: z.array(peopleId).max(500).optional(),
});
export type RecalculateAttendanceBody = z.infer<typeof RecalculateAttendanceBodySchema>;

export const RecalculateAttendanceResultSchema = z.strictObject({ queued: z.number().int() });
export type RecalculateAttendanceResult = z.infer<typeof RecalculateAttendanceResultSchema>;

/** The kinds of the exception report, in the order the report lists them (names/people/api.md 11c). */
export const ATTENDANCE_EXCEPTION_KINDS = [
  'missing_checkout',
  'late_beyond_grace',
  'absent_without_leave',
  'unmapped_punches',
  'punch_after_lock',
  'photo_missing',
] as const;
export const AttendanceExceptionKindSchema = z.enum(ATTENDANCE_EXCEPTION_KINDS);
export type AttendanceExceptionKind = z.infer<typeof AttendanceExceptionKindSchema>;

export const ListAttendanceExceptionsQuerySchema = z.strictObject({
  period: BsMonthKeySchema,
  kind: multi(AttendanceExceptionKindSchema),
});
export type ListAttendanceExceptionsQuery = z.infer<typeof ListAttendanceExceptionsQuerySchema>;

export const AttendanceExceptionDtoSchema = z.strictObject({
  kind: AttendanceExceptionKindSchema,
  employee: EmployeeRefDtoSchema.nullable(),
  workDate: peopleDate.nullable(),
  detail: z.string(),
  link: z.string(),
});
export type AttendanceExceptionDto = z.infer<typeof AttendanceExceptionDtoSchema>;
