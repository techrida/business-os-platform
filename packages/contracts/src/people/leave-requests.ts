// Leave requests (P7 unit H12; H13 fills conflicts). Days are 2-place strings. A field the caller may not read is left
// out of the response (rule A11), so the gated keys are optional.
import { z } from 'zod';

import { limitOffset, multi } from '../list-query.js';
import {
  BsMonthKeySchema,
  EmployeeRefDtoSchema,
  LeaveDayPartSchema,
  PeopleExpectedVersionSchema,
  PeopleQuantitySchema,
  PeopleReasonSchema,
  peopleDate,
  peopleDateTime,
  peopleId,
} from './common.js';
import {
  CalendarDayDtoSchema,
  CalendarDayKindSchema,
  WorkingDaysDtoSchema,
} from './work-calendar.js';

export const LEAVE_REQUEST_STATUSES = [
  'draft',
  'submitted',
  'manager_approved',
  'approved',
  'returned',
  'rejected',
  'cancelled',
  'cancel_requested',
] as const;
export const LeaveRequestStatusSchema = z.enum(LEAVE_REQUEST_STATUSES);
export type LeaveRequestStatus = z.infer<typeof LeaveRequestStatusSchema>;

export const LEAVE_CONFLICT_KINDS = ['work_item_due', 'project_manager_away'] as const;
export const LeaveConflictKindSchema = z.enum(LEAVE_CONFLICT_KINDS);

export const LeaveRequestInputSchema = z.strictObject({
  employeeId: peopleId.optional(),
  leaveTypeId: peopleId,
  startDate: peopleDate,
  endDate: peopleDate,
  startPart: LeaveDayPartSchema,
  endPart: LeaveDayPartSchema,
  reason: z.string().trim().max(2000).nullable().optional(),
});
export type LeaveRequestInput = z.infer<typeof LeaveRequestInputSchema>;

export const CreateLeaveRequestBodySchema = LeaveRequestInputSchema;
export type CreateLeaveRequestBody = z.infer<typeof CreateLeaveRequestBodySchema>;

export const UpdateLeaveRequestBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  request: LeaveRequestInputSchema,
});
export type UpdateLeaveRequestBody = z.infer<typeof UpdateLeaveRequestBodySchema>;

export const LeaveCancelRequestBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  reason: PeopleReasonSchema,
});
export type LeaveCancelRequestBody = z.infer<typeof LeaveCancelRequestBodySchema>;

export const DecideLeaveCancelBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  decision: z.enum(['accept', 'refuse']),
});
export type DecideLeaveCancelBody = z.infer<typeof DecideLeaveCancelBodySchema>;

export const LeaveCalendarSnapshotSchema = z.strictObject({
  calendarId: peopleId,
  days: z.array(
    z.strictObject({
      date: peopleDate,
      kind: CalendarDayKindSchema,
      counted: PeopleQuantitySchema,
    }),
  ),
  holidayRevisions: z.array(
    z.strictObject({
      bsYear: z.number().int(),
      revision: z.number().int(),
      published: z.boolean(),
    }),
  ),
});
export type LeaveCalendarSnapshot = z.infer<typeof LeaveCalendarSnapshotSchema>;

export const LeaveConflictSchema = z.strictObject({
  kind: LeaveConflictKindSchema,
  projectId: peopleId,
  projectName: z.string(),
  date: peopleDate.nullable(),
  detail: z.string(),
});
export type LeaveConflict = z.infer<typeof LeaveConflictSchema>;

export const LeaveRequestPreviewDtoSchema = z.strictObject({
  daysCounted: PeopleQuantitySchema,
  skipped: WorkingDaysDtoSchema.shape.skipped,
  calendarPublished: z.boolean(),
  evidenceRequired: z.boolean(),
  evidenceUploadAllowed: z.boolean(),
  balanceBefore: PeopleQuantitySchema,
  balanceAfter: PeopleQuantitySchema,
  conflicts: z.array(LeaveConflictSchema),
  blockers: z.array(z.string()),
});
export type LeaveRequestPreviewDto = z.infer<typeof LeaveRequestPreviewDtoSchema>;

export const ListLeaveRequestsQuerySchema = z.strictObject({
  view: z.enum(['mine', 'team', 'all']).optional(),
  employeeId: peopleId.optional(),
  status: multi(LeaveRequestStatusSchema),
  from: peopleDate.optional(),
  to: peopleDate.optional(),
  ...limitOffset({ max: 200, fallback: 50 }),
});
export type ListLeaveRequestsQuery = z.infer<typeof ListLeaveRequestsQuerySchema>;

export const LeaveRequestDtoSchema = z.strictObject({
  id: peopleId,
  number: z.string(),
  employee: EmployeeRefDtoSchema,
  startDate: peopleDate,
  endDate: peopleDate,
  startPart: LeaveDayPartSchema,
  endPart: LeaveDayPartSchema,
  daysCounted: PeopleQuantitySchema,
  status: LeaveRequestStatusSchema,
  paid: z.boolean(),
  approvalRequestId: peopleId.nullable(),
  filedBy: peopleId,
  submittedAt: peopleDateTime.nullable(),
  decidedAt: peopleDateTime.nullable(),
  cancelReason: z.string().nullable(),
  version: z.number().int(),
  updatedAt: peopleDateTime,
  calendarSnapshot: LeaveCalendarSnapshotSchema.nullable(),
  conflicts: z.array(LeaveConflictSchema),
  // With leave.sensitive.read over the employee, or when the type is not sensitive:
  leaveTypeId: peopleId.optional(),
  leaveTypeName: z.string().optional(),
  // With leave.sensitive.read over the employee only:
  reason: z.string().nullable().optional(),
  evidenceDocumentIds: z.array(peopleId).optional(),
  evidenceSeenAt: peopleDateTime.nullable().optional(),
  evidenceRequired: z.boolean().optional(),
  evidenceUploadAllowed: z.boolean().optional(),
});
export type LeaveRequestDto = z.infer<typeof LeaveRequestDtoSchema>;

export const LeaveApprovalFactsSchema = z.strictObject({
  lineManagerUserId: peopleId.nullable(),
  days: z.string(),
  paid: z.boolean(),
});
export type LeaveApprovalFacts = z.infer<typeof LeaveApprovalFactsSchema>;

/** The approval request's frozen snapshot. No leave type, reason or evidence (PPL-K3). */
export const LeaveApprovalSnapshotSchema = z.strictObject({
  employeeName: z.string(),
  startDate: peopleDate,
  endDate: peopleDate,
  days: z.string(),
  paid: z.boolean(),
});
export type LeaveApprovalSnapshot = z.infer<typeof LeaveApprovalSnapshotSchema>;

/** GET /v1/leave/overview: counts only, no names or types. null = the caller may not see that figure. */
export const LeaveOverviewDtoSchema = z.strictObject({
  onLeaveToday: z.number().int().min(0).nullable(),
  teamLeaveNext14Days: z.number().int().min(0).nullable(),
});
export type LeaveOverviewDto = z.infer<typeof LeaveOverviewDtoSchema>;

/** GET /v1/leave/team-calendar (H13). */
export const LeaveTeamCalendarQuerySchema = z.strictObject({ month: BsMonthKeySchema });
export type LeaveTeamCalendarQuery = z.infer<typeof LeaveTeamCalendarQuerySchema>;

/** The leave statuses the team calendar shows (H13). */
export const LEAVE_TEAM_CALENDAR_STATUSES = [
  'submitted',
  'manager_approved',
  'approved',
  'cancel_requested',
] as const;

export const LeaveTeamCalendarEntrySchema = z.strictObject({
  requestId: peopleId,
  startDate: peopleDate,
  endDate: peopleDate,
  status: LeaveRequestStatusSchema,
  label: z.string(),
  conflicts: z.array(LeaveConflictSchema),
});
export type LeaveTeamCalendarEntry = z.infer<typeof LeaveTeamCalendarEntrySchema>;

export const LeaveTeamCalendarDtoSchema = z.strictObject({
  month: BsMonthKeySchema,
  from: peopleDate,
  to: peopleDate,
  days: z.array(CalendarDayDtoSchema),
  rows: z.array(
    z.strictObject({
      employee: EmployeeRefDtoSchema,
      entries: z.array(LeaveTeamCalendarEntrySchema),
    }),
  ),
});
export type LeaveTeamCalendarDto = z.infer<typeof LeaveTeamCalendarDtoSchema>;
