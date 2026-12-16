// Finance schema file, filled by F30 (P7). Created empty by F00 so no later unit edits packages/db/src/index.ts.
// Drizzle tables for migration 0650_payroll_runs: payroll runs, payslips, payslip lines and payroll exceptions.
// F31 (0655) and F32 (0660) add payslip columns here. Not modelled: the guard trigger on payroll_component_versions.
import { sql } from 'drizzle-orm';
import {
  boolean,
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

import { approvalRequests } from './approvals.js';
import { documents } from './documents.js';
import { fiscalPeriods } from './gl-periods.js';
import { users } from './identity.js';
import { payrollComponents, payrollComponentVersions } from './payroll.js';
import { payrollInputRegisters } from './payroll-inputs.js';
import { employees } from './people.js';
import { appSchema, organizations, tenants } from './platform.js';

const money = (name: string) => numeric(name, { precision: 18, scale: 2 });

export const PAYROLL_RUN_KIND_VALUES = ['regular', 'off_cycle'] as const;
export const PAYROLL_RUN_STATUS_VALUES = [
  'draft',
  'calculated',
  'pending_approval',
  'locked',
  'superseded',
  'cancelled',
] as const;
export const PAYSLIP_STATUS_VALUES = ['draft', 'final', 'published', 'unpublished'] as const;
export const PAYROLL_EXCEPTION_CODE_VALUES = [
  'NO_SALARY',
  'NEGATIVE_NET',
  'EXAMPLE_CONFIG',
  'MISSING_INPUT',
  'NO_BANK_ACCOUNT',
  'FORMULA_ERROR',
] as const;
export const PAYROLL_EXCEPTION_SEVERITY_VALUES = ['blocks', 'warns'] as const;

export interface PayrollRunTotalsRow {
  gross: string;
  deductions: string;
  employerContributions: string;
  net: string;
  employees: number;
}

export const payrollRuns = appSchema.table(
  'payroll_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    fiscalPeriodId: uuid('fiscal_period_id').notNull(),
    runVersion: integer('run_version').notNull().default(1),
    kind: text('kind', { enum: PAYROLL_RUN_KIND_VALUES }).notNull(),
    /** True when the books are not live or the preparer chose trial; a trial run is never paid or published. */
    isTrial: boolean('is_trial').notNull(),
    inputRegisterId: uuid('input_register_id').notNull(),
    inputRegisterVersion: integer('input_register_version').notNull(),
    status: text('status', { enum: PAYROLL_RUN_STATUS_VALUES }).notNull().default('draft'),
    /** Redacted in audit rows. */
    totals: jsonb('totals')
      .$type<PayrollRunTotalsRow | Record<string, never>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    configHash: text('config_hash'),
    approvalRequestId: uuid('approval_request_id'),
    preparedBy: uuid('prepared_by').notNull(),
    calculatedAt: timestamp('calculated_at', { withTimezone: true }),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    supersededReason: text('superseded_reason'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'payroll_runs_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    unique('payroll_runs_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'payroll_runs_fiscal_period_fk',
      columns: [t.tenantId, t.organizationId, t.fiscalPeriodId],
      foreignColumns: [fiscalPeriods.tenantId, fiscalPeriods.organizationId, fiscalPeriods.id],
    }),
    check('payroll_runs_kind_check', sql`${t.kind} in ('regular', 'off_cycle')`),
    foreignKey({
      name: 'payroll_runs_input_register_fk',
      columns: [t.tenantId, t.organizationId, t.inputRegisterId],
      foreignColumns: [
        payrollInputRegisters.tenantId,
        payrollInputRegisters.organizationId,
        payrollInputRegisters.id,
      ],
    }),
    check(
      'payroll_runs_status_check',
      sql`${t.status} in ('draft', 'calculated', 'pending_approval', 'locked', 'superseded', 'cancelled')`,
    ),
    foreignKey({
      name: 'payroll_runs_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.approvalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    foreignKey({
      name: 'payroll_runs_prepared_by_user_fk',
      columns: [t.tenantId, t.preparedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('payroll_runs_version_check', sql`${t.version} >= 1`),
    unique('payroll_runs_tenant_org_period_kind_version_unique').on(
      t.tenantId,
      t.organizationId,
      t.fiscalPeriodId,
      t.kind,
      t.runVersion,
    ),
    uniqueIndex('payroll_runs_tenant_org_period_kind_live_unique')
      .on(t.tenantId, t.organizationId, t.fiscalPeriodId, t.kind)
      .where(sql`${t.status} not in ('cancelled', 'superseded')`),
    check('payroll_runs_run_version_check', sql`${t.runVersion} >= 1`),
    check(
      'payroll_runs_locked_check',
      sql`(${t.status} in ('locked', 'superseded')) = (${t.lockedAt} IS NOT NULL)`,
    ),
  ],
);

export const payslips = appSchema.table(
  'payslips',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    runId: uuid('run_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    /** Redacted in audit rows. */
    gross: money('gross').notNull(),
    /** Redacted in audit rows. */
    deductions: money('deductions').notNull(),
    /** Redacted in audit rows. Never written to open_items. */
    net: money('net').notNull(),
    status: text('status', { enum: PAYSLIP_STATUS_VALUES }).notNull().default('draft'),
    /** The generated PDF (document owner type `payslip`); null until the render job stores it. */
    documentId: uuid('document_id'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    publishedBy: uuid('published_by'),
    unpublishedAt: timestamp('unpublished_at', { withTimezone: true }),
    unpublishReason: text('unpublish_reason'),
    paidPayoutId: uuid('paid_payout_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  // payslips_paid_payout_fk is declared in SQL only (0660): payouts.ts imports this file, so the reverse import would be a cycle.
  (t) => [
    foreignKey({
      name: 'payslips_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    unique('payslips_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'payslips_run_fk',
      columns: [t.tenantId, t.organizationId, t.runId],
      foreignColumns: [payrollRuns.tenantId, payrollRuns.organizationId, payrollRuns.id],
    }),
    foreignKey({
      name: 'payslips_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    check(
      'payslips_status_check',
      sql`${t.status} in ('draft', 'final', 'published', 'unpublished')`,
    ),
    foreignKey({
      name: 'payslips_document_fk',
      columns: [t.tenantId, t.organizationId, t.documentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
    foreignKey({
      name: 'payslips_published_by_user_fk',
      columns: [t.tenantId, t.publishedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'payslips_published_check',
      sql`${t.status} <> 'published' OR (${t.publishedAt} IS NOT NULL AND ${t.publishedBy} IS NOT NULL)`,
    ),
    check(
      'payslips_unpublished_check',
      sql`${t.status} <> 'unpublished' OR (${t.unpublishedAt} IS NOT NULL AND ${t.unpublishReason} IS NOT NULL)`,
    ),
    unique('payslips_tenant_run_employee_unique').on(t.tenantId, t.runId, t.employeeId),
    check('payslips_amounts_check', sql`${t.net} = ${t.gross} - ${t.deductions}`),
    index('payslips_tenant_org_employee_idx').on(t.tenantId, t.organizationId, t.employeeId),
  ],
);

export const payslipLines = appSchema.table(
  'payslip_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    payslipId: uuid('payslip_id').notNull(),
    componentId: uuid('component_id').notNull(),
    componentVersionId: uuid('component_version_id').notNull(),
    /** The values the formula read. Redacted in audit rows. */
    inputs: jsonb('inputs')
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** Redacted in audit rows. */
    amount: money('amount').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'payslip_lines_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    unique('payslip_lines_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'payslip_lines_payslip_fk',
      columns: [t.tenantId, t.organizationId, t.payslipId],
      foreignColumns: [payslips.tenantId, payslips.organizationId, payslips.id],
    }),
    foreignKey({
      name: 'payslip_lines_component_fk',
      columns: [t.tenantId, t.organizationId, t.componentId],
      foreignColumns: [
        payrollComponents.tenantId,
        payrollComponents.organizationId,
        payrollComponents.id,
      ],
    }),
    foreignKey({
      name: 'payslip_lines_component_version_fk',
      columns: [t.tenantId, t.organizationId, t.componentVersionId],
      foreignColumns: [
        payrollComponentVersions.tenantId,
        payrollComponentVersions.organizationId,
        payrollComponentVersions.id,
      ],
    }),
    unique('payslip_lines_tenant_org_payslip_component_unique').on(
      t.tenantId,
      t.organizationId,
      t.payslipId,
      t.componentId,
    ),
  ],
);

export const payrollExceptions = appSchema.table(
  'payroll_exceptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    runId: uuid('run_id').notNull(),
    employeeId: uuid('employee_id'),
    code: text('code', { enum: PAYROLL_EXCEPTION_CODE_VALUES }).notNull(),
    detail: jsonb('detail')
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    severity: text('severity', { enum: PAYROLL_EXCEPTION_SEVERITY_VALUES }).notNull(),
    resolved: boolean('resolved').notNull().default(false),
    resolvedBy: uuid('resolved_by'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'payroll_exceptions_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    unique('payroll_exceptions_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'payroll_exceptions_run_fk',
      columns: [t.tenantId, t.organizationId, t.runId],
      foreignColumns: [payrollRuns.tenantId, payrollRuns.organizationId, payrollRuns.id],
    }),
    foreignKey({
      name: 'payroll_exceptions_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    check(
      'payroll_exceptions_code_check',
      sql`${t.code} in ('NO_SALARY', 'NEGATIVE_NET', 'EXAMPLE_CONFIG', 'MISSING_INPUT', 'NO_BANK_ACCOUNT', 'FORMULA_ERROR')`,
    ),
    check('payroll_exceptions_severity_check', sql`${t.severity} in ('blocks', 'warns')`),
    foreignKey({
      name: 'payroll_exceptions_resolved_by_user_fk',
      columns: [t.tenantId, t.resolvedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('payroll_exceptions_tenant_org_run_idx').on(t.tenantId, t.organizationId, t.runId),
  ],
);
