// Attendance periods and corrections (P7 unit H22). Names: plan/names/people/api.md section 11c.
import { z } from 'zod';

import { limitOffset, multi } from '../list-query.js';
import {
  EmployeeRefDtoSchema,
  PeopleExpectedVersionSchema,
  PeopleReasonSchema,
  peopleDate,
  peopleDateTime,
  peopleId,
} from './common.js';

export const ATTENDANCE_PERIOD_STATUSES = ['open', 'locked'] as const;
export const AttendancePeriodStatusSchema = z.enum(ATTENDANCE_PERIOD_STATUSES);
export type AttendancePeriodStatus = z.infer<typeof AttendancePeriodStatusSchema>;

export const ATTENDANCE_CORRECTION_KINDS = [
  'missed_punch',
  'wrong_time',
  'remote_work',
  'on_duty',
] as const;
export const AttendanceCorrectionKindSchema = z.enum(ATTENDANCE_CORRECTION_KINDS);
export type AttendanceCorrectionKind = z.infer<typeof AttendanceCorrectionKindSchema>;

export const ATTENDANCE_CORRECTION_STATUSES = [
  'draft',
  'submitted',
  'manager_approved',
  'approved',
  'returned',
  'rejected',
  'cancelled',
] as const;
export const AttendanceCorrectionStatusSchema = z.enum(ATTENDANCE_CORRECTION_STATUSES);
export type AttendanceCorrectionStatus = z.infer<typeof AttendanceCorrectionStatusSchema>;

export const PERIOD_REOPEN_SCOPES = ['period_and_register', 'register_only'] as const;
export const PeriodReopenScopeSchema = z.enum(PERIOD_REOPEN_SCOPES);
export type PeriodReopenScopeValue = z.infer<typeof PeriodReopenScopeSchema>;

export const AttendanceCorrectionInputSchema = z.strictObject({
  employeeId: peopleId.optional(),
  workDate: peopleDate,
  kind: AttendanceCorrectionKindSchema,
  requestedIn: peopleDateTime.nullable().optional(),
  requestedOut: peopleDateTime.nullable().optional(),
  reason: z.string().trim().min(1).max(1000),
});
export type AttendanceCorrectionInput = z.infer<typeof AttendanceCorrectionInputSchema>;

export const CreateAttendanceCorrectionBodySchema = AttendanceCorrectionInputSchema;
export type CreateAttendanceCorrectionBody = z.infer<typeof CreateAttendanceCorrectionBodySchema>;

export const UpdateAttendanceCorrectionBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  correction: AttendanceCorrectionInputSchema,
});
export type UpdateAttendanceCorrectionBody = z.infer<typeof UpdateAttendanceCorrectionBodySchema>;

export const ListAttendanceCorrectionsQuerySchema = z.strictObject({
  view: z.enum(['mine', 'team', 'all']).optional(),
  employeeId: peopleId.optional(),
  status: multi(AttendanceCorrectionStatusSchema),
  from: peopleDate.optional(),
  to: peopleDate.optional(),
  ...limitOffset({ max: 200, fallback: 50 }),
});
export type ListAttendanceCorrectionsQuery = z.infer<typeof ListAttendanceCorrectionsQuerySchema>;

export const AttendanceCorrectionDtoSchema = z.strictObject({
  id: peopleId,
  number: z.string(),
  employeeId: peopleId,
  workDate: peopleDate,
  kind: AttendanceCorrectionKindSchema,
  requestedIn: peopleDateTime.nullable(),
  requestedOut: peopleDateTime.nullable(),
  reason: z.string(),
  status: AttendanceCorrectionStatusSchema,
  approvalRequestId: peopleId.nullable(),
  lockedPeriod: z.boolean(),
  appliedAt: peopleDateTime.nullable(),
  filedBy: peopleId,
  submittedAt: peopleDateTime.nullable(),
  decidedAt: peopleDateTime.nullable(),
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  employee: EmployeeRefDtoSchema,
  /** H22 addition (section 15 choice 6): ids of the live files attached to the correction. */
  evidenceDocumentIds: z.array(peopleId),
});
export type AttendanceCorrectionDto = z.infer<typeof AttendanceCorrectionDtoSchema>;

export const AttendanceCorrectionFactsSchema = z.strictObject({
  lineManagerUserId: peopleId.nullable(),
  lockedPeriod: z.boolean(),
});
export type AttendanceCorrectionFacts = z.infer<typeof AttendanceCorrectionFactsSchema>;

export const AttendanceCorrectionSnapshotSchema = z.strictObject({
  employeeName: z.string(),
  workDate: peopleDate,
  kind: AttendanceCorrectionKindSchema,
  requestedIn: peopleDateTime.nullable(),
  requestedOut: peopleDateTime.nullable(),
});
export type AttendanceCorrectionSnapshot = z.infer<typeof AttendanceCorrectionSnapshotSchema>;

export const ListAttendancePeriodsQuerySchema = z.strictObject({
  bsYear: z.coerce.number().int().optional(),
});
export type ListAttendancePeriodsQuery = z.infer<typeof ListAttendancePeriodsQuerySchema>;

export const AttendancePeriodDtoSchema = z.strictObject({
  id: peopleId,
  periodStart: peopleDate,
  periodEnd: peopleDate,
  bsYear: z.number().int(),
  bsMonth: z.number().int(),
  status: AttendancePeriodStatusSchema,
  lockCount: z.number().int(),
  lockedBy: peopleId.nullable(),
  lockedAt: peopleDateTime.nullable(),
  reopenRequestId: peopleId.nullable(),
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  label: z.string(),
  queuedDays: z.number().int(),
  registerStatus: z.string().nullable(),
  /** H22 addition (section 15 choice 7): the name of `lockedBy`, for the column "Locked by". */
  lockedByName: z.string().nullable(),
});
export type AttendancePeriodDto = z.infer<typeof AttendancePeriodDtoSchema>;

export const PeriodReopenRequestBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  scope: PeriodReopenScopeSchema,
  reason: PeopleReasonSchema,
});
export type PeriodReopenRequestBody = z.infer<typeof PeriodReopenRequestBodySchema>;

export const PeriodReopenFactsSchema = z.strictObject({ scope: PeriodReopenScopeSchema });
export type PeriodReopenFacts = z.infer<typeof PeriodReopenFactsSchema>;

export const PeriodReopenSnapshotSchema = z.strictObject({
  periodLabel: z.string(),
  periodStart: peopleDate,
  periodEnd: peopleDate,
  scope: PeriodReopenScopeSchema,
  reason: z.string(),
});
export type PeriodReopenSnapshot = z.infer<typeof PeriodReopenSnapshotSchema>;
