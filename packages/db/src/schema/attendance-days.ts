// Daily attendance (P7 unit H20). SQL source: migrations/0455_attendance_days.sql (names must match). The FK on
// period_id and the lock guard come from unit H22 (migration 0465).
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { shifts } from './attendance-shifts.js';
import { leaveRequests } from './leave-requests.js';
import { employees } from './people.js';
import { appSchema, organizations, tenants } from './platform.js';

export const ATTENDANCE_DAY_KINDS = ['workday', 'weekend', 'holiday'] as const;
export const ATTENDANCE_DAY_STATUSES = [
  'present',
  'half_day',
  'absent',
  'on_leave',
  'holiday',
  'weekend',
  'incomplete',
] as const;
export const ATTENDANCE_DAY_EXCEPTION_CODES = [
  'missing_checkout',
  'late_beyond_grace',
  'absent_without_leave',
  'photo_missing',
  'no_shift',
  'calendar_unpublished',
] as const;

export const attendanceDays = appSchema.table(
  'attendance_days',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    workDate: date('work_date', { mode: 'string' }).notNull(),
    dayKind: text('day_kind', { enum: ATTENDANCE_DAY_KINDS }).notNull(),
    shiftId: uuid('shift_id'),
    firstIn: timestamp('first_in', { withTimezone: true }),
    lastOut: timestamp('last_out', { withTimezone: true }),
    workedMinutes: integer('worked_minutes').notNull().default(0),
    lateMinutes: integer('late_minutes').notNull().default(0),
    earlyMinutes: integer('early_minutes').notNull().default(0),
    overtimeMinutes: integer('overtime_minutes').notNull().default(0),
    status: text('status', { enum: ATTENDANCE_DAY_STATUSES }).notNull(),
    leaveRequestId: uuid('leave_request_id'),
    sources: jsonb('sources')
      .notNull()
      .default(sql`'[]'::jsonb`),
    exceptionCodes: text('exception_codes')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    calcVersion: integer('calc_version').notNull().default(1),
    computedAt: timestamp('computed_at', { withTimezone: true }).notNull().defaultNow(),
    periodId: uuid('period_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('attendance_days_tenant_id_unique').on(t.tenantId, t.id),
    unique('attendance_days_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('attendance_days_tenant_org_employee_date_unique').on(
      t.tenantId,
      t.organizationId,
      t.employeeId,
      t.workDate,
    ),
    foreignKey({
      name: 'attendance_days_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'attendance_days_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'attendance_days_shift_fk',
      columns: [t.tenantId, t.organizationId, t.shiftId],
      foreignColumns: [shifts.tenantId, shifts.organizationId, shifts.id],
    }),
    foreignKey({
      name: 'attendance_days_leave_request_fk',
      columns: [t.tenantId, t.organizationId, t.leaveRequestId],
      foreignColumns: [leaveRequests.tenantId, leaveRequests.organizationId, leaveRequests.id],
    }),
    check('attendance_days_day_kind_check', sql`${t.dayKind} in ('workday', 'weekend', 'holiday')`),
    check(
      'attendance_days_status_check',
      sql`${t.status} in ('present', 'half_day', 'absent', 'on_leave', 'holiday', 'weekend', 'incomplete')`,
    ),
    check(
      'attendance_days_minutes_check',
      sql`${t.workedMinutes} >= 0 AND ${t.lateMinutes} >= 0 AND ${t.earlyMinutes} >= 0 AND ${t.overtimeMinutes} >= 0`,
    ),
    index('attendance_days_tenant_org_date_idx').on(t.tenantId, t.organizationId, t.workDate),
    index('attendance_days_tenant_org_period_idx').on(t.tenantId, t.organizationId, t.periodId),
  ],
);
