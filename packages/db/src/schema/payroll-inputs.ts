// Payroll-input register (P7 H23, migration 0470_payroll_inputs.sql). names/people/tables.md section 21.
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { attendancePeriods } from './attendance-periods.js';
import { users } from './identity.js';
import { employees } from './people.js';
import { appSchema, organizations, tenants } from './platform.js';

export const PAYROLL_MANUAL_INPUT_KINDS = ['deduction', 'addition'] as const;
export const PAYROLL_MANUAL_INPUT_STATUSES = ['draft', 'approved', 'cancelled'] as const;
export const PAYROLL_REGISTER_STATUSES = ['draft', 'locked', 'superseded'] as const;
export const PAYROLL_INPUT_LINE_KINDS = [
  'period_days',
  'working_days',
  'present_days',
  'paid_leave_days',
  'unpaid_leave_days',
  'absent_days',
  'late_minutes',
  'overtime_minutes',
  'worked_non_working_days',
  'advance_recovery',
  'manual_deduction',
  'manual_addition',
  'prior_period_adjustment',
] as const;
export const PAYROLL_INPUT_LINE_UNITS = ['days', 'minutes', 'npr'] as const;
export const PAYROLL_INPUT_SOURCE_TYPES = [
  'attendance_period',
  'expense_payment_handoff',
  'payroll_manual_input',
  'attendance_correction',
] as const;
export const PAYROLL_INPUT_EXCEPTION_CODES = [
  'attendance_incomplete',
  'pending_leave',
  'pending_correction',
  'unmapped_punches',
  'no_shift',
  'no_join_date',
  'calendar_unpublished',
  'advance_overdue',
] as const;
export const PAYROLL_INPUT_EXCEPTION_SEVERITIES = ['blocker', 'warning'] as const;

export const payrollManualInputs = appSchema.table(
  'payroll_manual_inputs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    periodId: uuid('period_id').notNull(),
    kind: text('kind', { enum: PAYROLL_MANUAL_INPUT_KINDS }).notNull(),
    amountNpr: numeric('amount_npr', { precision: 18, scale: 2 }).notNull(),
    reason: text('reason').notNull(),
    status: text('status', { enum: PAYROLL_MANUAL_INPUT_STATUSES }).notNull().default('draft'),
    enteredBy: uuid('entered_by').notNull(),
    approvedBy: uuid('approved_by'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('payroll_manual_inputs_tenant_id_unique').on(t.tenantId, t.id),
    unique('payroll_manual_inputs_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'payroll_manual_inputs_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'payroll_manual_inputs_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'payroll_manual_inputs_period_fk',
      columns: [t.tenantId, t.organizationId, t.periodId],
      foreignColumns: [
        attendancePeriods.tenantId,
        attendancePeriods.organizationId,
        attendancePeriods.id,
      ],
    }),
    foreignKey({
      name: 'payroll_manual_inputs_entered_by_user_fk',
      columns: [t.tenantId, t.enteredBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'payroll_manual_inputs_approved_by_user_fk',
      columns: [t.tenantId, t.approvedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('payroll_manual_inputs_kind_check', sql`${t.kind} in ('deduction', 'addition')`),
    check(
      'payroll_manual_inputs_status_check',
      sql`${t.status} in ('draft', 'approved', 'cancelled')`,
    ),
    check('payroll_manual_inputs_amount_check', sql`${t.amountNpr} > 0`),
    check(
      'payroll_manual_inputs_approved_check',
      sql`(${t.status} = 'approved') = (${t.approvedBy} IS NOT NULL) AND (${t.approvedBy} IS NULL) = (${t.approvedAt} IS NULL)`,
    ),
    check(
      'payroll_manual_inputs_sod_check',
      sql`${t.approvedBy} IS NULL OR ${t.approvedBy} <> ${t.enteredBy}`,
    ),
    check('payroll_manual_inputs_version_check', sql`${t.version} >= 1`),
    index('payroll_manual_inputs_tenant_org_period_idx').on(
      t.tenantId,
      t.organizationId,
      t.periodId,
      t.status,
    ),
  ],
);

export const payrollInputRegisters = appSchema.table(
  'payroll_input_registers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    periodId: uuid('period_id').notNull(),
    versionNo: integer('version_no').notNull().default(1),
    status: text('status', { enum: PAYROLL_REGISTER_STATUSES }).notNull().default('draft'),
    builtAt: timestamp('built_at', { withTimezone: true }).notNull().defaultNow(),
    builtBy: uuid('built_by').notNull(),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    lockedBy: uuid('locked_by'),
    sourceDigest: text('source_digest'),
    reopenReason: text('reopen_reason'),
    consumedRefId: uuid('consumed_ref_id'),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('payroll_input_registers_tenant_id_unique').on(t.tenantId, t.id),
    unique('payroll_input_registers_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('payroll_input_registers_tenant_org_period_version_unique').on(
      t.tenantId,
      t.organizationId,
      t.periodId,
      t.versionNo,
    ),
    uniqueIndex('payroll_input_registers_one_live_per_period')
      .on(t.tenantId, t.organizationId, t.periodId)
      .where(sql`${t.status} in ('draft', 'locked')`),
    foreignKey({
      name: 'payroll_input_registers_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'payroll_input_registers_period_fk',
      columns: [t.tenantId, t.organizationId, t.periodId],
      foreignColumns: [
        attendancePeriods.tenantId,
        attendancePeriods.organizationId,
        attendancePeriods.id,
      ],
    }),
    foreignKey({
      name: 'payroll_input_registers_built_by_user_fk',
      columns: [t.tenantId, t.builtBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'payroll_input_registers_locked_by_user_fk',
      columns: [t.tenantId, t.lockedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'payroll_input_registers_status_check',
      sql`${t.status} in ('draft', 'locked', 'superseded')`,
    ),
    check(
      'payroll_input_registers_locked_check',
      sql`(${t.status} = 'draft') = (${t.lockedAt} IS NULL) AND (${t.lockedAt} IS NULL) = (${t.sourceDigest} IS NULL)`,
    ),
    check(
      'payroll_input_registers_consumed_check',
      sql`(${t.consumedRefId} IS NULL) = (${t.consumedAt} IS NULL) AND (${t.consumedRefId} IS NULL OR ${t.status} <> 'draft')`,
    ),
    check('payroll_input_registers_version_no_check', sql`${t.versionNo} >= 1`),
    check('payroll_input_registers_version_check', sql`${t.version} >= 1`),
  ],
);

export const payrollInputLines = appSchema.table(
  'payroll_input_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    registerId: uuid('register_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    kind: text('kind').notNull(),
    quantity: numeric('quantity', { precision: 10, scale: 2 }),
    unit: text('unit', { enum: PAYROLL_INPUT_LINE_UNITS }).notNull(),
    amountNpr: numeric('amount_npr', { precision: 18, scale: 2 }),
    sourceType: text('source_type', { enum: PAYROLL_INPUT_SOURCE_TYPES }).notNull(),
    sourceId: uuid('source_id'),
    sourceSnapshot: jsonb('source_snapshot')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('payroll_input_lines_tenant_id_unique').on(t.tenantId, t.id),
    unique('payroll_input_lines_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'payroll_input_lines_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'payroll_input_lines_register_fk',
      columns: [t.tenantId, t.organizationId, t.registerId],
      foreignColumns: [
        payrollInputRegisters.tenantId,
        payrollInputRegisters.organizationId,
        payrollInputRegisters.id,
      ],
    }).onDelete('cascade'),
    foreignKey({
      name: 'payroll_input_lines_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    check('payroll_input_lines_kind_check', sql`${t.kind} ~ '^[a-z][a-z0-9_]{0,59}$'`),
    check('payroll_input_lines_unit_check', sql`${t.unit} in ('days', 'minutes', 'npr')`),
    check(
      'payroll_input_lines_value_check',
      sql`(${t.unit} = 'npr') = (${t.amountNpr} IS NOT NULL) AND (${t.unit} = 'npr') = (${t.quantity} IS NULL)`,
    ),
    check(
      'payroll_input_lines_source_type_check',
      sql`${t.sourceType} in ('attendance_period', 'expense_payment_handoff', 'payroll_manual_input', 'attendance_correction')`,
    ),
    index('payroll_input_lines_tenant_org_register_employee_idx').on(
      t.tenantId,
      t.organizationId,
      t.registerId,
      t.employeeId,
    ),
    index('payroll_input_lines_tenant_org_source_idx').on(
      t.tenantId,
      t.organizationId,
      t.sourceType,
      t.sourceId,
    ),
  ],
);

export const payrollInputExceptions = appSchema.table(
  'payroll_input_exceptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    registerId: uuid('register_id').notNull(),
    employeeId: uuid('employee_id'),
    code: text('code', { enum: PAYROLL_INPUT_EXCEPTION_CODES }).notNull(),
    severity: text('severity', { enum: PAYROLL_INPUT_EXCEPTION_SEVERITIES }).notNull(),
    detail: text('detail').notNull(),
    waivedBy: uuid('waived_by'),
    waivedAt: timestamp('waived_at', { withTimezone: true }),
    waiveReason: text('waive_reason'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('payroll_input_exceptions_tenant_id_unique').on(t.tenantId, t.id),
    unique('payroll_input_exceptions_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'payroll_input_exceptions_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'payroll_input_exceptions_register_fk',
      columns: [t.tenantId, t.organizationId, t.registerId],
      foreignColumns: [
        payrollInputRegisters.tenantId,
        payrollInputRegisters.organizationId,
        payrollInputRegisters.id,
      ],
    }).onDelete('cascade'),
    foreignKey({
      name: 'payroll_input_exceptions_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'payroll_input_exceptions_waived_by_user_fk',
      columns: [t.tenantId, t.waivedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'payroll_input_exceptions_code_check',
      sql`${t.code} in ('attendance_incomplete', 'pending_leave', 'pending_correction', 'unmapped_punches', 'no_shift', 'no_join_date', 'calendar_unpublished', 'advance_overdue')`,
    ),
    check('payroll_input_exceptions_severity_check', sql`${t.severity} in ('blocker', 'warning')`),
    check(
      'payroll_input_exceptions_waived_check',
      sql`(${t.waivedBy} IS NULL) = (${t.waivedAt} IS NULL) AND (${t.waivedBy} IS NULL) = (${t.waiveReason} IS NULL)`,
    ),
    check('payroll_input_exceptions_version_check', sql`${t.version} >= 1`),
    index('payroll_input_exceptions_tenant_org_register_idx').on(
      t.tenantId,
      t.organizationId,
      t.registerId,
      t.severity,
    ),
  ],
);
