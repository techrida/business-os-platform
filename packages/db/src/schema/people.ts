// People lane (P7): people.ts. Filled by H02; tables in plan names/people/tables.md section 3.
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { users } from './identity.js';
import { appSchema, opsSchema, organizations, tenants } from './platform.js';

export const EMPLOYMENT_TYPES = [
  'permanent',
  'probation',
  'contract',
  'part_time',
  'intern',
  'consultant',
] as const;
export const EMPLOYEE_STATUSES = ['onboarding', 'active', 'suspended', 'exited'] as const;
export const EMPLOYEE_GENDERS = ['female', 'male', 'other', 'undisclosed'] as const;
export const EMPLOYEE_IDENTIFIER_KINDS = [
  'pan',
  'citizenship',
  'ssf',
  'passport',
  'other',
] as const;
export const EMPLOYEE_BANK_ACCOUNT_STATUSES = ['active', 'retired'] as const;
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
export const PEOPLE_JOB_NAMES = ['people.daily', 'people.retention'] as const;

// Same local type as packages/db/src/schema/vendors.ts:46-49.
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

export const employees = appSchema.table(
  'employees',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    employeeNo: text('employee_no').notNull(),
    userId: uuid('user_id'),
    legalName: text('legal_name').notNull(),
    preferredName: text('preferred_name'),
    workEmail: text('work_email'),
    workPhone: text('work_phone'),
    employmentType: text('employment_type', { enum: EMPLOYMENT_TYPES }),
    status: text('status', { enum: EMPLOYEE_STATUSES }).notNull().default('onboarding'),
    joinDate: date('join_date'),
    probationEndDate: date('probation_end_date'),
    confirmedOn: date('confirmed_on'),
    exitDate: date('exit_date'),
    exitReason: text('exit_reason'),
    suspendReason: text('suspend_reason'),
    gender: text('gender', { enum: EMPLOYEE_GENDERS }),
    dateOfBirth: date('date_of_birth'),
    personalEmail: text('personal_email'),
    personalPhone: text('personal_phone'),
    currentAddress: jsonb('current_address'),
    permanentAddress: jsonb('permanent_address'),
    emergencyContact: jsonb('emergency_contact'),
    recordComplete: boolean('record_complete').notNull().default(false),
    previousEmployeeId: uuid('previous_employee_id'),
    personalPurgedAt: timestamp('personal_purged_at', { withTimezone: true }),
    createdBy: uuid('created_by'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('employees_tenant_id_unique').on(t.tenantId, t.id),
    unique('employees_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('employees_tenant_org_employee_no_unique').on(
      t.tenantId,
      t.organizationId,
      t.employeeNo,
    ),
    foreignKey({
      name: 'employees_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'employees_user_fk',
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'employees_previous_employee_fk',
      columns: [t.tenantId, t.organizationId, t.previousEmployeeId],
      foreignColumns: [t.tenantId, t.organizationId, t.id],
    }),
    foreignKey({
      name: 'employees_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'employees_employment_type_check',
      sql`${t.employmentType} IS NULL OR ${t.employmentType} in ('permanent', 'probation', 'contract', 'part_time', 'intern', 'consultant')`,
    ),
    check(
      'employees_status_check',
      sql`${t.status} in ('onboarding', 'active', 'suspended', 'exited')`,
    ),
    check(
      'employees_gender_check',
      sql`${t.gender} IS NULL OR ${t.gender} in ('female', 'male', 'other', 'undisclosed')`,
    ),
    check('employees_employee_no_check', sql`length(btrim(${t.employeeNo})) BETWEEN 1 AND 40`),
    check('employees_legal_name_check', sql`length(btrim(${t.legalName})) BETWEEN 1 AND 200`),
    check(
      'employees_exit_check',
      sql`(${t.status} <> 'exited' OR ${t.exitDate} IS NOT NULL) AND ((${t.exitDate} IS NULL) = (${t.exitReason} IS NULL))`,
    ),
    check('employees_version_check', sql`${t.version} >= 1`),
    uniqueIndex('employees_tenant_org_user_live_unique')
      .on(t.tenantId, t.organizationId, t.userId)
      .where(sql`${t.userId} IS NOT NULL AND ${t.status} <> 'exited'`),
    index('employees_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
    index('employees_legal_name_trgm_idx').using('gin', t.legalName.op('gin_trgm_ops')), // form of identity.ts:72
  ],
);

export const employeeIdentifiers = appSchema.table(
  'employee_identifiers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    kind: text('kind', { enum: EMPLOYEE_IDENTIFIER_KINDS }).notNull(),
    valueEnc: bytea('value_enc'),
    last4: text('last4'),
    purgedAt: timestamp('purged_at', { withTimezone: true }),
    updatedBy: uuid('updated_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('employee_identifiers_tenant_id_unique').on(t.tenantId, t.id),
    unique('employee_identifiers_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('employee_identifiers_tenant_org_employee_kind_unique').on(
      t.tenantId,
      t.organizationId,
      t.employeeId,
      t.kind,
    ),
    foreignKey({
      name: 'employee_identifiers_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'employee_identifiers_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'employee_identifiers_updated_by_user_fk',
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'employee_identifiers_kind_check',
      sql`${t.kind} in ('pan', 'citizenship', 'ssf', 'passport', 'other')`,
    ),
    check(
      'employee_identifiers_purged_check',
      sql`(${t.purgedAt} IS NULL) = (${t.valueEnc} IS NOT NULL) AND (${t.valueEnc} IS NULL) = (${t.last4} IS NULL)`,
    ),
    check('employee_identifiers_version_check', sql`${t.version} >= 1`),
  ],
);

export const employeeBankAccounts = appSchema.table(
  'employee_bank_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    bankName: text('bank_name').notNull(),
    branch: text('branch'),
    accountName: text('account_name').notNull(),
    accountNumberEnc: bytea('account_number_enc'),
    last4: text('last4'),
    isPrimary: boolean('is_primary').notNull().default(false),
    status: text('status', { enum: EMPLOYEE_BANK_ACCOUNT_STATUSES }).notNull().default('active'),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    purgedAt: timestamp('purged_at', { withTimezone: true }),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('employee_bank_accounts_tenant_id_unique').on(t.tenantId, t.id),
    unique('employee_bank_accounts_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'employee_bank_accounts_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'employee_bank_accounts_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'employee_bank_accounts_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('employee_bank_accounts_status_check', sql`${t.status} in ('active', 'retired')`),
    check(
      'employee_bank_accounts_retired_at_check',
      sql`(${t.status} = 'retired') = (${t.retiredAt} IS NOT NULL)`,
    ),
    check(
      'employee_bank_accounts_purged_check',
      sql`(${t.purgedAt} IS NULL) = (${t.accountNumberEnc} IS NOT NULL) AND (${t.accountNumberEnc} IS NULL) = (${t.last4} IS NULL)`,
    ),
    check(
      'employee_bank_accounts_names_check',
      sql`length(btrim(${t.bankName})) > 0 AND length(btrim(${t.accountName})) > 0`,
    ),
    check('employee_bank_accounts_version_check', sql`${t.version} >= 1`),
    uniqueIndex('employee_bank_accounts_one_primary_per_employee')
      .on(t.tenantId, t.organizationId, t.employeeId)
      .where(sql`${t.isPrimary} AND ${t.status} = 'active'`),
    index('employee_bank_accounts_tenant_org_employee_idx').on(
      t.tenantId,
      t.organizationId,
      t.employeeId,
    ),
  ],
);

export const attendanceRecalcQueue = opsSchema.table(
  'attendance_recalc_queue',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    workDate: date('work_date').notNull(),
    reason: text('reason', { enum: ATTENDANCE_RECALC_REASONS }).notNull(),
    queuedAt: timestamp('queued_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('attendance_recalc_queue_tenant_org_employee_date_unique').on(
      t.tenantId,
      t.organizationId,
      t.employeeId,
      t.workDate,
    ),
    foreignKey({
      name: 'attendance_recalc_queue_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    check(
      'attendance_recalc_queue_reason_check',
      sql`${t.reason} in ('import', 'mapping', 'checkin', 'correction', 'leave', 'shift', 'calendar', 'manual', 'first_run')`,
    ),
    index('attendance_recalc_queue_queued_idx').on(t.queuedAt),
  ],
);

export const peopleJobRuns = opsSchema.table(
  'people_job_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    job: text('job', { enum: PEOPLE_JOB_NAMES }).notNull(),
    runDate: date('run_date').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    detail: jsonb('detail')
      .notNull()
      .default(sql`'{}'::jsonb`), // form of quotations.ts:350
  },
  (t) => [
    unique('people_job_runs_tenant_org_job_date_unique').on(
      t.tenantId,
      t.organizationId,
      t.job,
      t.runDate,
    ),
    check('people_job_runs_job_check', sql`${t.job} in ('people.daily', 'people.retention')`),
  ],
);
