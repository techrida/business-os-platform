// Leave requests (P7 unit H12). SQL source: migrations/0435_leave_requests.sql (names must match). The overlap rule is
// in the service (a lock on the employees row), not here. Days are numeric(6,2), read as strings.
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { approvalRequests } from './approvals.js';
import { users } from './identity.js';
import { leaveTypePolicies, leaveTypes } from './leave.js';
import { employees } from './people.js';
import { appSchema, organizations, tenants } from './platform.js';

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
export const LEAVE_DAY_PARTS = ['full', 'first_half', 'second_half'] as const;

/** Shape of leave_requests.calendar_snapshot. Mirrors LeaveCalendarSnapshotSchema (contracts). */
export interface LeaveCalendarSnapshot {
  calendarId: string;
  days: { date: string; kind: 'workday' | 'half_day' | 'weekend' | 'holiday'; counted: string }[];
  holidayRevisions: { bsYear: number; revision: number; published: boolean }[];
}
/** Shape of one leave_requests.conflict_snapshot item. Mirrors LeaveConflictSchema (contracts). */
export interface LeaveConflictSnapshot {
  kind: 'work_item_due' | 'project_manager_away';
  projectId: string;
  projectName: string;
  date: string | null;
  detail: string;
}

export const leaveRequests = appSchema.table(
  'leave_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    number: text('number').notNull(),
    employeeId: uuid('employee_id').notNull(),
    leaveTypeId: uuid('leave_type_id').notNull(),
    policyId: uuid('policy_id'),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    endDate: date('end_date', { mode: 'string' }).notNull(),
    startPart: text('start_part', { enum: LEAVE_DAY_PARTS }).notNull().default('full'),
    endPart: text('end_part', { enum: LEAVE_DAY_PARTS }).notNull().default('full'),
    daysCounted: numeric('days_counted', { precision: 6, scale: 2 }).notNull(),
    calendarSnapshot: jsonb('calendar_snapshot').$type<LeaveCalendarSnapshot>(),
    conflictSnapshot: jsonb('conflict_snapshot').$type<LeaveConflictSnapshot[]>(),
    reason: text('reason'),
    status: text('status', { enum: LEAVE_REQUEST_STATUSES }).notNull().default('draft'),
    approvalRequestId: uuid('approval_request_id'),
    filedBy: uuid('filed_by').notNull(),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    cancelReason: text('cancel_reason'),
    evidenceSeenBy: uuid('evidence_seen_by'),
    evidenceSeenAt: timestamp('evidence_seen_at', { withTimezone: true }),
    reasonPurgedAt: timestamp('reason_purged_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('leave_requests_tenant_id_unique').on(t.tenantId, t.id),
    unique('leave_requests_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('leave_requests_tenant_org_number_unique').on(t.tenantId, t.organizationId, t.number),
    foreignKey({
      name: 'leave_requests_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'leave_requests_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'leave_requests_leave_type_fk',
      columns: [t.tenantId, t.organizationId, t.leaveTypeId],
      foreignColumns: [leaveTypes.tenantId, leaveTypes.organizationId, leaveTypes.id],
    }),
    foreignKey({
      name: 'leave_requests_policy_fk',
      columns: [t.tenantId, t.organizationId, t.policyId],
      foreignColumns: [
        leaveTypePolicies.tenantId,
        leaveTypePolicies.organizationId,
        leaveTypePolicies.id,
      ],
    }),
    foreignKey({
      name: 'leave_requests_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.approvalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    foreignKey({
      name: 'leave_requests_filed_by_user_fk',
      columns: [t.tenantId, t.filedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'leave_requests_evidence_seen_by_user_fk',
      columns: [t.tenantId, t.evidenceSeenBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'leave_requests_status_check',
      sql`${t.status} in ('draft', 'submitted', 'manager_approved', 'approved', 'returned', 'rejected', 'cancelled', 'cancel_requested')`,
    ),
    check(
      'leave_requests_start_part_check',
      sql`${t.startPart} in ('full', 'first_half', 'second_half')`,
    ),
    check(
      'leave_requests_end_part_check',
      sql`${t.endPart} in ('full', 'first_half', 'second_half')`,
    ),
    check('leave_requests_dates_check', sql`${t.endDate} >= ${t.startDate}`),
    check(
      'leave_requests_parts_check',
      sql`(${t.startDate} = ${t.endDate} AND ${t.startPart} = ${t.endPart}) OR (${t.startDate} < ${t.endDate} AND ${t.startPart} in ('full', 'second_half') AND ${t.endPart} in ('full', 'first_half'))`,
    ),
    check('leave_requests_days_counted_check', sql`${t.daysCounted} >= 0`),
    check(
      'leave_requests_evidence_seen_check',
      sql`(${t.evidenceSeenBy} IS NULL) = (${t.evidenceSeenAt} IS NULL)`,
    ),
    check('leave_requests_version_check', sql`${t.version} >= 1`),
    index('leave_requests_tenant_org_employee_start_idx').on(
      t.tenantId,
      t.organizationId,
      t.employeeId,
      t.startDate,
    ),
    index('leave_requests_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
    index('leave_requests_tenant_org_dates_idx').on(
      t.tenantId,
      t.organizationId,
      t.startDate,
      t.endDate,
    ),
  ],
);
