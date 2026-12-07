// Shifts and shift assignments (P7 unit H19). SQL source: migrations/0400_shifts.sql (names must match). The
// overlap guard (shift_assignments_guard, constraint name shift_assignments_no_overlap) lives in SQL only.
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
  time,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { users } from './identity.js';
import { employees } from './people.js';
import { appSchema, organizations, tenants } from './platform.js';

export const SHIFT_STATUSES = ['active', 'retired'] as const;

export const shifts = appSchema.table(
  'shifts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    name: text('name').notNull(),
    startTime: time('start_time').notNull(),
    endTime: time('end_time').notNull(),
    crossesMidnight: boolean('crosses_midnight').notNull().default(false),
    breakMinutes: integer('break_minutes').notNull().default(0),
    graceInMinutes: integer('grace_in_minutes').notNull().default(0),
    graceOutMinutes: integer('grace_out_minutes').notNull().default(0),
    fullDayMinutes: integer('full_day_minutes').notNull(),
    halfDayMinutes: integer('half_day_minutes').notNull(),
    overtimeAfterMinutes: integer('overtime_after_minutes'),
    status: text('status', { enum: SHIFT_STATUSES }).notNull().default('active'),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('shifts_tenant_id_unique').on(t.tenantId, t.id),
    unique('shifts_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'shifts_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'shifts_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    uniqueIndex('shifts_tenant_org_active_name_unique')
      .on(t.tenantId, t.organizationId, sql`lower(btrim(${t.name}))`)
      .where(sql`${t.status} = 'active'`),
    check('shifts_status_check', sql`${t.status} in ('active', 'retired')`),
    check('shifts_times_check', sql`${t.crossesMidnight} = (${t.endTime} <= ${t.startTime})`),
    check(
      'shifts_minutes_check',
      sql`${t.breakMinutes} >= 0 AND ${t.graceInMinutes} >= 0 AND ${t.graceOutMinutes} >= 0 AND ${t.halfDayMinutes} > 0 AND ${t.fullDayMinutes} >= ${t.halfDayMinutes} AND ${t.fullDayMinutes} <= 1440 AND (${t.overtimeAfterMinutes} IS NULL OR ${t.overtimeAfterMinutes} >= ${t.fullDayMinutes})`,
    ),
    check('shifts_name_check', sql`length(btrim(${t.name})) BETWEEN 1 AND 120`),
    check('shifts_version_check', sql`${t.version} >= 1`),
  ],
);

export const shiftAssignments = appSchema.table(
  'shift_assignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    employeeId: uuid('employee_id'),
    shiftId: uuid('shift_id').notNull(),
    weekdays: smallint('weekdays').array().notNull(),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('shift_assignments_tenant_id_unique').on(t.tenantId, t.id),
    unique('shift_assignments_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'shift_assignments_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'shift_assignments_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'shift_assignments_shift_fk',
      columns: [t.tenantId, t.organizationId, t.shiftId],
      foreignColumns: [shifts.tenantId, shifts.organizationId, shifts.id],
    }),
    foreignKey({
      name: 'shift_assignments_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('shift_assignments_tenant_org_employee_from_idx').on(
      t.tenantId,
      t.organizationId,
      t.employeeId,
      t.effectiveFrom,
    ),
    check(
      'shift_assignments_weekdays_check',
      sql`cardinality(${t.weekdays}) >= 1 AND ${t.weekdays} <@ ARRAY[1,2,3,4,5,6,7]::smallint[]`,
    ),
    check(
      'shift_assignments_dates_check',
      sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    check('shift_assignments_version_check', sql`${t.version} >= 1`),
  ],
);
