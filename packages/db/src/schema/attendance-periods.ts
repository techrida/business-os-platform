// Attendance periods and corrections (P7 unit H22). SQL source: migrations/0465_attendance_periods_corrections.sql
// (names must match). The no-overlap exclusion and the attendance_days guard live in SQL only.
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { approvalRequests } from './approvals.js';
import { users } from './identity.js';
import { employees } from './people.js';
import { appSchema, organizations, tenants } from './platform.js';

export const ATTENDANCE_PERIOD_STATUSES = ['open', 'locked'] as const;
export const ATTENDANCE_CORRECTION_KINDS = [
  'missed_punch',
  'wrong_time',
  'remote_work',
  'on_duty',
] as const;
export const ATTENDANCE_CORRECTION_STATUSES = [
  'draft',
  'submitted',
  'manager_approved',
  'approved',
  'returned',
  'rejected',
  'cancelled',
] as const;

export const attendancePeriods = appSchema.table(
  'attendance_periods',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    periodStart: date('period_start', { mode: 'string' }).notNull(),
    periodEnd: date('period_end', { mode: 'string' }).notNull(),
    bsYear: smallint('bs_year').notNull(),
    bsMonth: smallint('bs_month').notNull(),
    status: text('status', { enum: ATTENDANCE_PERIOD_STATUSES }).notNull().default('open'),
    lockCount: integer('lock_count').notNull().default(0),
    lockedBy: uuid('locked_by'),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    reopenRequestId: uuid('reopen_request_id'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('attendance_periods_tenant_id_unique').on(t.tenantId, t.id),
    unique('attendance_periods_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('attendance_periods_tenant_org_bs_month_unique').on(
      t.tenantId,
      t.organizationId,
      t.bsYear,
      t.bsMonth,
    ),
    foreignKey({
      name: 'attendance_periods_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'attendance_periods_locked_by_user_fk',
      columns: [t.tenantId, t.lockedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'attendance_periods_reopen_request_fk',
      columns: [t.tenantId, t.organizationId, t.reopenRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    check('attendance_periods_status_check', sql`${t.status} in ('open', 'locked')`),
    check('attendance_periods_bs_month_check', sql`${t.bsMonth} BETWEEN 1 AND 12`),
    check('attendance_periods_dates_check', sql`${t.periodEnd} > ${t.periodStart}`),
    check(
      'attendance_periods_locked_check',
      sql`(${t.status} = 'locked') = (${t.lockedAt} IS NOT NULL)`,
    ),
    check('attendance_periods_version_check', sql`${t.version} >= 1`),
  ],
);

export const attendanceCorrections = appSchema.table(
  'attendance_corrections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    number: text('number').notNull(),
    employeeId: uuid('employee_id').notNull(),
    workDate: date('work_date', { mode: 'string' }).notNull(),
    kind: text('kind', { enum: ATTENDANCE_CORRECTION_KINDS }).notNull(),
    requestedIn: timestamp('requested_in', { withTimezone: true }),
    requestedOut: timestamp('requested_out', { withTimezone: true }),
    reason: text('reason').notNull(),
    status: text('status', { enum: ATTENDANCE_CORRECTION_STATUSES }).notNull().default('draft'),
    approvalRequestId: uuid('approval_request_id'),
    lockedPeriod: boolean('locked_period').notNull().default(false),
    appliedAt: timestamp('applied_at', { withTimezone: true }),
    filedBy: uuid('filed_by').notNull(),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('attendance_corrections_tenant_id_unique').on(t.tenantId, t.id),
    unique('attendance_corrections_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('attendance_corrections_tenant_org_number_unique').on(
      t.tenantId,
      t.organizationId,
      t.number,
    ),
    foreignKey({
      name: 'attendance_corrections_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'attendance_corrections_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'attendance_corrections_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.approvalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    foreignKey({
      name: 'attendance_corrections_filed_by_user_fk',
      columns: [t.tenantId, t.filedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'attendance_corrections_kind_check',
      sql`${t.kind} in ('missed_punch', 'wrong_time', 'remote_work', 'on_duty')`,
    ),
    check(
      'attendance_corrections_status_check',
      sql`${t.status} in ('draft', 'submitted', 'manager_approved', 'approved', 'returned', 'rejected', 'cancelled')`,
    ),
    check(
      'attendance_corrections_times_check',
      sql`(${t.kind} in ('remote_work', 'on_duty') OR ${t.requestedIn} IS NOT NULL OR ${t.requestedOut} IS NOT NULL) AND (${t.requestedIn} IS NULL OR ${t.requestedOut} IS NULL OR ${t.requestedOut} > ${t.requestedIn})`,
    ),
    check(
      'attendance_corrections_reason_check',
      sql`length(btrim(${t.reason})) BETWEEN 1 AND 1000`,
    ),
    check('attendance_corrections_version_check', sql`${t.version} >= 1`),
    index('attendance_corrections_tenant_org_employee_date_idx').on(
      t.tenantId,
      t.organizationId,
      t.employeeId,
      t.workDate,
    ),
    index('attendance_corrections_tenant_org_status_idx').on(
      t.tenantId,
      t.organizationId,
      t.status,
    ),
  ],
);
