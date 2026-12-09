// Leave types, dated rules, leave years, the append-only balance ledger and accrual runs (P7 unit H11).
// SQL source: migrations/0390_leave_setup.sql (names must match; the EXCLUDE constraints and the append-only
// trigger are in SQL only). Days are numeric(6,2), read as strings.
import { sql } from 'drizzle-orm';
import {
  boolean,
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

import { users } from './identity.js';
import { employees } from './people.js';
import { appSchema, organizations, tenants } from './platform.js';

export const LEAVE_TYPE_STATUSES = ['draft', 'active', 'retired'] as const;
export const LEAVE_TYPE_KEYS = [
  'annual',
  'sick',
  'casual',
  'maternity',
  'paternity',
  'bereavement',
  'unpaid',
  'compensatory',
  'other',
] as const;
export const LEAVE_ACCRUAL_METHODS = ['none', 'upfront_yearly', 'monthly'] as const;
export const LEAVE_PAYROLL_IMPACTS = ['none', 'unpaid_deduction'] as const;
export const LEAVE_YEAR_BASES = ['fiscal_year', 'bs_calendar_year'] as const;
export const LEAVE_YEAR_STATUSES = ['open', 'closed'] as const;
export const LEAVE_BALANCE_ENTRY_KINDS = [
  'opening',
  'accrual',
  'taken',
  'returned',
  'carry_forward',
  'expiry',
  'adjustment',
  'comp_credit',
] as const;
export const LEAVE_BALANCE_SOURCE_TYPES = [
  'leave_request',
  'leave_accrual_run',
  'leave_year',
  'manual',
] as const;
export const LEAVE_ACCRUAL_RUN_STATUSES = ['running', 'completed'] as const;

/** Shape of leave_type_policies.eligibility. An absent key means "any". Mirrors LeaveEligibilitySchema (contracts). */
export interface LeaveEligibility {
  genders?: string[];
  employmentTypes?: string[];
  minServiceDays?: number;
}

export const leaveTypes = appSchema.table(
  'leave_types',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    paid: boolean('paid').notNull().default(true),
    sensitive: boolean('sensitive').notNull().default(false),
    status: text('status', { enum: LEAVE_TYPE_STATUSES }).notNull().default('draft'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    confirmedBy: uuid('confirmed_by'),
    createdBy: uuid('created_by'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('leave_types_tenant_id_unique').on(t.tenantId, t.id),
    unique('leave_types_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('leave_types_tenant_org_key_unique').on(t.tenantId, t.organizationId, t.key),
    foreignKey({
      name: 'leave_types_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'leave_types_confirmed_by_user_fk',
      columns: [t.tenantId, t.confirmedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'leave_types_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('leave_types_status_check', sql`${t.status} in ('draft', 'active', 'retired')`),
    check('leave_types_key_check', sql`${t.key} ~ '^[a-z][a-z0-9_]{0,39}$'`),
    check('leave_types_name_check', sql`length(btrim(${t.name})) BETWEEN 1 AND 120`),
    check('leave_types_version_check', sql`${t.version} >= 1`),
  ],
);

export const leaveTypePolicies = appSchema.table(
  'leave_type_policies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    leaveTypeId: uuid('leave_type_id').notNull(),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    accrualMethod: text('accrual_method', { enum: LEAVE_ACCRUAL_METHODS })
      .notNull()
      .default('none'),
    accrualDays: numeric('accrual_days', { precision: 6, scale: 2 }),
    maxBalanceDays: numeric('max_balance_days', { precision: 6, scale: 2 }),
    carryForwardCapDays: numeric('carry_forward_cap_days', { precision: 6, scale: 2 }),
    carryForwardExpiryMonths: integer('carry_forward_expiry_months'),
    eligibility: jsonb('eligibility')
      .$type<LeaveEligibility>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    evidenceAfterDays: integer('evidence_after_days'),
    maxConsecutiveDays: integer('max_consecutive_days'),
    allowHalfDay: boolean('allow_half_day').notNull().default(true),
    allowNegative: boolean('allow_negative').notNull().default(false),
    negativeLimitDays: numeric('negative_limit_days', { precision: 6, scale: 2 }),
    countNonWorkingDays: boolean('count_non_working_days').notNull().default(false),
    payrollImpact: text('payroll_impact', { enum: LEAVE_PAYROLL_IMPACTS })
      .notNull()
      .default('none'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    confirmedBy: uuid('confirmed_by'),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('leave_type_policies_tenant_id_unique').on(t.tenantId, t.id),
    unique('leave_type_policies_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'leave_type_policies_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'leave_type_policies_leave_type_fk',
      columns: [t.tenantId, t.organizationId, t.leaveTypeId],
      foreignColumns: [leaveTypes.tenantId, leaveTypes.organizationId, leaveTypes.id],
    }),
    foreignKey({
      name: 'leave_type_policies_confirmed_by_user_fk',
      columns: [t.tenantId, t.confirmedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'leave_type_policies_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'leave_type_policies_accrual_method_check',
      sql`${t.accrualMethod} in ('none', 'upfront_yearly', 'monthly')`,
    ),
    check(
      'leave_type_policies_payroll_impact_check',
      sql`${t.payrollImpact} in ('none', 'unpaid_deduction')`,
    ),
    check(
      'leave_type_policies_dates_check',
      sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    check(
      'leave_type_policies_numbers_check',
      sql`(${t.accrualDays} IS NULL OR ${t.accrualDays} >= 0) AND (${t.maxBalanceDays} IS NULL OR ${t.maxBalanceDays} >= 0) AND (${t.carryForwardCapDays} IS NULL OR ${t.carryForwardCapDays} >= 0) AND (${t.carryForwardExpiryMonths} IS NULL OR ${t.carryForwardExpiryMonths} >= 0) AND (${t.evidenceAfterDays} IS NULL OR ${t.evidenceAfterDays} >= 0) AND (${t.maxConsecutiveDays} IS NULL OR ${t.maxConsecutiveDays} >= 0) AND (${t.negativeLimitDays} IS NULL OR ${t.negativeLimitDays} >= 0)`,
    ),
    check(
      'leave_type_policies_negative_check',
      sql`${t.allowNegative} OR ${t.negativeLimitDays} IS NULL`,
    ),
    check('leave_type_policies_version_check', sql`${t.version} >= 1`),
  ],
);

export const leaveYears = appSchema.table(
  'leave_years',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    label: text('label').notNull(),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    basis: text('basis', { enum: LEAVE_YEAR_BASES }).notNull(),
    status: text('status', { enum: LEAVE_YEAR_STATUSES }).notNull().default('open'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedBy: uuid('closed_by'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('leave_years_tenant_id_unique').on(t.tenantId, t.id),
    unique('leave_years_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('leave_years_tenant_org_label_unique').on(t.tenantId, t.organizationId, t.label),
    foreignKey({
      name: 'leave_years_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'leave_years_closed_by_user_fk',
      columns: [t.tenantId, t.closedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('leave_years_basis_check', sql`${t.basis} in ('fiscal_year', 'bs_calendar_year')`),
    check('leave_years_status_check', sql`${t.status} in ('open', 'closed')`),
    check('leave_years_dates_check', sql`${t.endDate} > ${t.startDate}`),
    check('leave_years_closed_check', sql`(${t.status} = 'closed') = (${t.closedAt} IS NOT NULL)`),
    check('leave_years_version_check', sql`${t.version} >= 1`),
  ],
);

export const leaveBalanceEntries = appSchema.table(
  'leave_balance_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    leaveTypeId: uuid('leave_type_id').notNull(),
    leaveYearId: uuid('leave_year_id').notNull(),
    entryKind: text('entry_kind', { enum: LEAVE_BALANCE_ENTRY_KINDS }).notNull(),
    days: numeric('days', { precision: 6, scale: 2 }).notNull(),
    effectiveDate: date('effective_date').notNull(),
    sourceType: text('source_type', { enum: LEAVE_BALANCE_SOURCE_TYPES }).notNull(),
    sourceId: uuid('source_id').notNull(),
    note: text('note'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('leave_balance_entries_tenant_id_unique').on(t.tenantId, t.id),
    unique('leave_balance_entries_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('leave_balance_entries_source_unique').on(
      t.tenantId,
      t.organizationId,
      t.employeeId,
      t.leaveTypeId,
      t.leaveYearId,
      t.entryKind,
      t.sourceType,
      t.sourceId,
    ),
    foreignKey({
      name: 'leave_balance_entries_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'leave_balance_entries_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'leave_balance_entries_leave_type_fk',
      columns: [t.tenantId, t.organizationId, t.leaveTypeId],
      foreignColumns: [leaveTypes.tenantId, leaveTypes.organizationId, leaveTypes.id],
    }),
    foreignKey({
      name: 'leave_balance_entries_leave_year_fk',
      columns: [t.tenantId, t.organizationId, t.leaveYearId],
      foreignColumns: [leaveYears.tenantId, leaveYears.organizationId, leaveYears.id],
    }),
    foreignKey({
      name: 'leave_balance_entries_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'leave_balance_entries_entry_kind_check',
      sql`${t.entryKind} in ('opening', 'accrual', 'taken', 'returned', 'carry_forward', 'expiry', 'adjustment', 'comp_credit')`,
    ),
    check(
      'leave_balance_entries_source_type_check',
      sql`${t.sourceType} in ('leave_request', 'leave_accrual_run', 'leave_year', 'manual')`,
    ),
    check(
      'leave_balance_entries_sign_check',
      sql`(${t.entryKind} in ('taken', 'expiry') AND ${t.days} < 0) OR (${t.entryKind} in ('accrual', 'returned', 'carry_forward', 'comp_credit') AND ${t.days} > 0) OR (${t.entryKind} in ('opening', 'adjustment') AND ${t.days} <> 0)`,
    ),
    index('leave_balance_entries_tenant_org_employee_type_year_idx').on(
      t.tenantId,
      t.organizationId,
      t.employeeId,
      t.leaveTypeId,
      t.leaveYearId,
    ),
  ],
);

export const leaveAccrualRuns = appSchema.table(
  'leave_accrual_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    periodStart: date('period_start').notNull(),
    periodEnd: date('period_end').notNull(),
    status: text('status', { enum: LEAVE_ACCRUAL_RUN_STATUSES }).notNull().default('running'),
    employeesCount: integer('employees_count').notNull().default(0),
    ranAt: timestamp('ran_at', { withTimezone: true }).notNull().defaultNow(),
    ranBy: uuid('ran_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('leave_accrual_runs_tenant_id_unique').on(t.tenantId, t.id),
    unique('leave_accrual_runs_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('leave_accrual_runs_tenant_org_period_unique').on(
      t.tenantId,
      t.organizationId,
      t.periodStart,
      t.periodEnd,
    ),
    foreignKey({
      name: 'leave_accrual_runs_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'leave_accrual_runs_ran_by_user_fk',
      columns: [t.tenantId, t.ranBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('leave_accrual_runs_status_check', sql`${t.status} in ('running', 'completed')`),
    check('leave_accrual_runs_dates_check', sql`${t.periodEnd} >= ${t.periodStart}`),
  ],
);
