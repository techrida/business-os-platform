// Expense categories, limits, claims, lines and receipts (P7 unit H14). SQL source: migrations/0395_expense_claims.sql
// (names must match). Money is numeric(18,2) and FX rates numeric(18,6), read as strings.
import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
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
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { approvalRequests } from './approvals.js';
import { expenseAccounts } from './company-accounts.js';
import { costCenters } from './cost-centers.js';
import { documents } from './documents.js';
import { departments, users } from './identity.js';
import { employees } from './people.js';
import { appSchema, organizations, tenants } from './platform.js';
import { projects } from './projects.js';

export const EXPENSE_CATEGORY_STATUSES = ['active', 'retired'] as const;
export const EXPENSE_LIMIT_BASES = ['per_claim', 'per_day', 'per_month'] as const;
export const EXPENSE_LIMIT_BREACH_ACTIONS = ['block', 'escalate'] as const;
export const EXPENSE_CLAIM_STATUSES = [
  'draft',
  'submitted',
  'returned',
  'rejected',
  'cancelled',
  'approved',
  'settled',
  'paid',
] as const;
export const EXPENSE_PAYMENT_METHODS = [
  'cash',
  'personal_card',
  'bank_transfer',
  'wallet',
  'company_paid',
] as const;
export const EXPENSE_POLICY_FLAGS = [
  'receipt_missing',
  'over_limit_block',
  'over_limit_escalate',
] as const;
export const EXPENSE_CURRENCIES = ['NPR', 'INR', 'USD'] as const;

export const expenseCategories = appSchema.table(
  'expense_categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    name: text('name').notNull(),
    expenseAccountId: uuid('expense_account_id').notNull(),
    receiptRequired: boolean('receipt_required').notNull().default(true),
    receiptExemptBelowNpr: numeric('receipt_exempt_below_npr', { precision: 18, scale: 2 }),
    status: text('status', { enum: EXPENSE_CATEGORY_STATUSES }).notNull().default('active'),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('expense_categories_tenant_id_unique').on(t.tenantId, t.id),
    unique('expense_categories_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'expense_categories_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'expense_categories_expense_account_fk',
      columns: [t.tenantId, t.organizationId, t.expenseAccountId],
      foreignColumns: [
        expenseAccounts.tenantId,
        expenseAccounts.organizationId,
        expenseAccounts.id,
      ],
    }),
    foreignKey({
      name: 'expense_categories_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    uniqueIndex('expense_categories_tenant_org_active_name_unique')
      .on(t.tenantId, t.organizationId, sql`lower(btrim(${t.name}))`)
      .where(sql`${t.status} = 'active'`),
    check('expense_categories_status_check', sql`${t.status} in ('active', 'retired')`),
    check('expense_categories_name_check', sql`length(btrim(${t.name})) BETWEEN 1 AND 120`),
    check(
      'expense_categories_receipt_exempt_check',
      sql`${t.receiptExemptBelowNpr} IS NULL OR ${t.receiptExemptBelowNpr} > 0`,
    ),
    check('expense_categories_version_check', sql`${t.version} >= 1`),
  ],
);

export const expensePolicyLimits = appSchema.table(
  'expense_policy_limits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    categoryId: uuid('category_id'),
    roleKey: text('role_key'),
    departmentId: uuid('department_id'),
    projectId: uuid('project_id'),
    basis: text('basis', { enum: EXPENSE_LIMIT_BASES }).notNull(),
    limitNpr: numeric('limit_npr', { precision: 18, scale: 2 }).notNull(),
    onBreach: text('on_breach', { enum: EXPENSE_LIMIT_BREACH_ACTIONS }).notNull(),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('expense_policy_limits_tenant_id_unique').on(t.tenantId, t.id),
    unique('expense_policy_limits_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'expense_policy_limits_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'expense_policy_limits_category_fk',
      columns: [t.tenantId, t.organizationId, t.categoryId],
      foreignColumns: [
        expenseCategories.tenantId,
        expenseCategories.organizationId,
        expenseCategories.id,
      ],
    }),
    foreignKey({
      name: 'expense_policy_limits_department_fk',
      columns: [t.tenantId, t.organizationId, t.departmentId],
      foreignColumns: [departments.tenantId, departments.organizationId, departments.id],
    }),
    foreignKey({
      name: 'expense_policy_limits_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'expense_policy_limits_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('expense_policy_limits_tenant_org_category_idx').on(
      t.tenantId,
      t.organizationId,
      t.categoryId,
    ),
    check(
      'expense_policy_limits_basis_check',
      sql`${t.basis} in ('per_claim', 'per_day', 'per_month')`,
    ),
    check('expense_policy_limits_on_breach_check', sql`${t.onBreach} in ('block', 'escalate')`),
    check('expense_policy_limits_limit_check', sql`${t.limitNpr} > 0`),
    check(
      'expense_policy_limits_dates_check',
      sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    check('expense_policy_limits_version_check', sql`${t.version} >= 1`),
  ],
);

export const expenseClaims = appSchema.table(
  'expense_claims',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    number: text('number').notNull(),
    employeeId: uuid('employee_id').notNull(),
    purpose: text('purpose').notNull(),
    costCenterId: uuid('cost_center_id').notNull(),
    projectId: uuid('project_id'),
    advanceId: uuid('advance_id'),
    totalNpr: numeric('total_npr', { precision: 18, scale: 2 }).notNull().default('0'),
    reimbursableNpr: numeric('reimbursable_npr', { precision: 18, scale: 2 })
      .notNull()
      .default('0'),
    advanceAppliedNpr: numeric('advance_applied_npr', { precision: 18, scale: 2 })
      .notNull()
      .default('0'),
    payableNpr: numeric('payable_npr', { precision: 18, scale: 2 }).notNull().default('0'),
    overPolicy: boolean('over_policy').notNull().default(false),
    status: text('status', { enum: EXPENSE_CLAIM_STATUSES }).notNull().default('draft'),
    approvalRequestId: uuid('approval_request_id'),
    filedBy: uuid('filed_by').notNull(),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('expense_claims_tenant_id_unique').on(t.tenantId, t.id),
    unique('expense_claims_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('expense_claims_tenant_org_number_unique').on(t.tenantId, t.organizationId, t.number),
    foreignKey({
      name: 'expense_claims_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'expense_claims_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'expense_claims_cost_center_fk',
      columns: [t.tenantId, t.organizationId, t.costCenterId],
      foreignColumns: [costCenters.tenantId, costCenters.organizationId, costCenters.id],
    }),
    foreignKey({
      name: 'expense_claims_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'expense_claims_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.approvalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    foreignKey({
      name: 'expense_claims_filed_by_user_fk',
      columns: [t.tenantId, t.filedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('expense_claims_tenant_org_employee_idx').on(
      t.tenantId,
      t.organizationId,
      t.employeeId,
      t.createdAt,
    ),
    index('expense_claims_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
    index('expense_claims_tenant_org_advance_idx')
      .on(t.tenantId, t.organizationId, t.advanceId)
      .where(sql`${t.advanceId} IS NOT NULL`),
    check(
      'expense_claims_status_check',
      sql`${t.status} in ('draft', 'submitted', 'returned', 'rejected', 'cancelled', 'approved', 'settled', 'paid')`,
    ),
    check(
      'expense_claims_amounts_check',
      sql`${t.totalNpr} >= 0 AND ${t.reimbursableNpr} >= 0 AND ${t.reimbursableNpr} <= ${t.totalNpr} AND ${t.advanceAppliedNpr} >= 0 AND ${t.payableNpr} >= 0 AND ${t.payableNpr} = ${t.reimbursableNpr} - ${t.advanceAppliedNpr}`,
    ),
    check('expense_claims_purpose_check', sql`length(btrim(${t.purpose})) BETWEEN 1 AND 500`),
    check('expense_claims_version_check', sql`${t.version} >= 1`),
  ],
);

export const expenseClaimLines = appSchema.table(
  'expense_claim_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    claimId: uuid('claim_id').notNull(),
    lineNo: integer('line_no').notNull(),
    expenseDate: date('expense_date').notNull(),
    categoryId: uuid('category_id').notNull(),
    merchant: text('merchant'),
    description: text('description'),
    paymentMethod: text('payment_method', { enum: EXPENSE_PAYMENT_METHODS }).notNull(),
    currency: char('currency', { length: 3, enum: EXPENSE_CURRENCIES }).notNull().default('NPR'),
    amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
    taxAmount: numeric('tax_amount', { precision: 18, scale: 2 }).notNull().default('0'),
    fxRate: numeric('fx_rate', { precision: 18, scale: 6 }).notNull(),
    fxRateDate: date('fx_rate_date').notNull(),
    fxRateSource: text('fx_rate_source').notNull(),
    amountNpr: numeric('amount_npr', { precision: 18, scale: 2 }).notNull(),
    costCenterId: uuid('cost_center_id'),
    projectId: uuid('project_id'),
    reimbursable: boolean('reimbursable').notNull().default(true),
    policyFlags: jsonb('policy_flags')
      .$type<(typeof EXPENSE_POLICY_FLAGS)[number][]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('expense_claim_lines_tenant_id_unique').on(t.tenantId, t.id),
    unique('expense_claim_lines_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('expense_claim_lines_tenant_org_claim_line_no_unique').on(
      t.tenantId,
      t.organizationId,
      t.claimId,
      t.lineNo,
    ),
    foreignKey({
      name: 'expense_claim_lines_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'expense_claim_lines_claim_fk',
      columns: [t.tenantId, t.organizationId, t.claimId],
      foreignColumns: [expenseClaims.tenantId, expenseClaims.organizationId, expenseClaims.id],
    }),
    foreignKey({
      name: 'expense_claim_lines_category_fk',
      columns: [t.tenantId, t.organizationId, t.categoryId],
      foreignColumns: [
        expenseCategories.tenantId,
        expenseCategories.organizationId,
        expenseCategories.id,
      ],
    }),
    foreignKey({
      name: 'expense_claim_lines_cost_center_fk',
      columns: [t.tenantId, t.organizationId, t.costCenterId],
      foreignColumns: [costCenters.tenantId, costCenters.organizationId, costCenters.id],
    }),
    foreignKey({
      name: 'expense_claim_lines_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    check(
      'expense_claim_lines_payment_method_check',
      sql`${t.paymentMethod} in ('cash', 'personal_card', 'bank_transfer', 'wallet', 'company_paid')`,
    ),
    check('expense_claim_lines_currency_check', sql`${t.currency} in ('NPR', 'INR', 'USD')`),
    check(
      'expense_claim_lines_amount_check',
      sql`${t.amount} > 0 AND ${t.taxAmount} >= 0 AND ${t.taxAmount} <= ${t.amount} AND ${t.amountNpr} > 0 AND ${t.fxRate} > 0`,
    ),
    check(
      'expense_claim_lines_company_paid_check',
      sql`${t.paymentMethod} <> 'company_paid' OR NOT ${t.reimbursable}`,
    ),
    check('expense_claim_lines_line_no_check', sql`${t.lineNo} >= 1`),
  ],
);

export const expenseClaimReceipts = appSchema.table(
  'expense_claim_receipts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    lineId: uuid('line_id').notNull(),
    documentId: uuid('document_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('expense_claim_receipts_tenant_id_unique').on(t.tenantId, t.id),
    unique('expense_claim_receipts_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('expense_claim_receipts_tenant_org_line_document_unique').on(
      t.tenantId,
      t.organizationId,
      t.lineId,
      t.documentId,
    ),
    foreignKey({
      name: 'expense_claim_receipts_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'expense_claim_receipts_line_fk',
      columns: [t.tenantId, t.organizationId, t.lineId],
      foreignColumns: [
        expenseClaimLines.tenantId,
        expenseClaimLines.organizationId,
        expenseClaimLines.id,
      ],
    }).onDelete('cascade'),
    foreignKey({
      name: 'expense_claim_receipts_document_fk',
      columns: [t.tenantId, t.organizationId, t.documentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
  ],
);
