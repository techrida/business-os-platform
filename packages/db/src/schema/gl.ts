// Drizzle tables for migrations 0520_gl_core and 0521_gl_core_rules (P7 unit F03): the general ledger core.
// Money is numeric(18,2) and FX rates numeric(18,6), read as strings; wrap them in decimal.js, never Number().
// The SQL is the source of truth; this file only types the queries, so keep the two in step.
// gl-schema.test.ts compares them. journals and journal_lines are append-only and written only by the posting
// engine (apps/api modules/gl/engine). Never set createdXid on an insert: journal_lines_same_transaction
// compares journals.created_xid with the current transaction id.
// Not modelled here (SQL only): the triggers of 0521, the privileges and the tenant policy.
import { sql } from 'drizzle-orm';
import {
  bigint,
  customType,
  boolean,
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { companyBankAccounts } from './company-accounts.js';
import { costCenters } from './cost-centers.js';
import { adviserSignoffs } from './gl-books.js';
import { fiscalPeriods } from './gl-periods.js';
import { departments, users } from './identity.js';
import { openItems, postingEvents, withholdingCodes } from './ledger.js';
import { appSchema, organizations, partyRoles, tenants } from './platform.js';
import { projects } from './projects.js';
import { taxCodes } from './quotations.js';

export const GL_ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'income', 'expense'] as const;
export const GL_SIDES = ['debit', 'credit'] as const;
export const CASH_FLOW_TAGS = ['operating', 'investing', 'financing', 'cash'] as const;
export const GL_ACCOUNT_STATUSES = ['active', 'retired'] as const;
export const JOURNAL_TYPES = [
  'system',
  'manual',
  'opening',
  'reversal',
  'revaluation',
  'depreciation',
  'payroll',
  'closing',
] as const;

const money = (name: string) => numeric(name, { precision: 18, scale: 2 });
/** Postgres xid8, read as a string. */
const xid8 = customType<{ data: string }>({ dataType: () => 'xid8' });
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

/** The chart of accounts of one entity. `effectiveTo` is exclusive. `currency` null means NPR only. */
export const glAccounts = appSchema.table(
  'gl_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    type: text('type', { enum: GL_ACCOUNT_TYPES }).notNull(),
    parentId: uuid('parent_id'),
    isPostable: boolean('is_postable').notNull().default(true),
    isControl: boolean('is_control').notNull().default(false),
    normalSide: text('normal_side', { enum: GL_SIDES }).notNull(),
    currency: char('currency', { length: 3 }),
    cashFlowTag: text('cash_flow_tag', { enum: CASH_FLOW_TAGS }),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    effectiveTo: date('effective_to', { mode: 'string' }),
    status: text('status', { enum: GL_ACCOUNT_STATUSES }).notNull().default('active'),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    isExample: boolean('is_example').notNull().default(false),
    signoffId: uuid('signoff_id'),
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('gl_accounts_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    uniqueIndex('gl_accounts_tenant_org_code_unique').on(
      t.tenantId,
      t.organizationId,
      sql`lower(${t.code})`,
    ),
    foreignKey({
      name: 'gl_accounts_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'gl_accounts_parent_fk',
      columns: [t.tenantId, t.organizationId, t.parentId],
      foreignColumns: [t.tenantId, t.organizationId, t.id],
    }),
    foreignKey({
      name: 'gl_accounts_signoff_fk',
      columns: [t.tenantId, t.organizationId, t.signoffId],
      foreignColumns: [
        adviserSignoffs.tenantId,
        adviserSignoffs.organizationId,
        adviserSignoffs.id,
      ],
    }),
    check(
      'gl_accounts_type_check',
      sql`${t.type} in ('asset', 'liability', 'equity', 'income', 'expense')`,
    ),
    check('gl_accounts_normal_side_check', sql`${t.normalSide} in ('debit', 'credit')`),
    check(
      'gl_accounts_cash_flow_tag_check',
      sql`${t.cashFlowTag} in ('operating', 'investing', 'financing', 'cash')`,
    ),
    check('gl_accounts_status_check', sql`${t.status} in ('active', 'retired')`),
    check('gl_accounts_version_check', sql`${t.version} >= 1`),
    check('gl_accounts_code_check', sql`btrim(${t.code}) <> ''`),
    check('gl_accounts_name_check', sql`btrim(${t.name}) <> ''`),
    check(
      'gl_accounts_currency_check',
      sql`${t.currency} IS NULL OR ${t.currency} in ('NPR', 'INR', 'USD')`,
    ),
    check(
      'gl_accounts_period_check',
      sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} > ${t.effectiveFrom}`,
    ),
    check(
      'gl_accounts_retired_at_check',
      sql`(${t.status} = 'retired') = (${t.retiredAt} IS NOT NULL)`,
    ),
    check('gl_accounts_control_check', sql`NOT ${t.isControl} OR ${t.isPostable}`),
  ],
);

/** Which account plays a named role from a date. Append-only: a change is a new row. */
export const glAccountRoles = appSchema.table(
  'gl_account_roles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    roleKey: text('role_key').notNull(),
    glAccountId: uuid('gl_account_id').notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('gl_account_roles_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('gl_account_roles_tenant_org_role_from_unique').on(
      t.tenantId,
      t.organizationId,
      t.roleKey,
      t.effectiveFrom,
    ),
    foreignKey({
      name: 'gl_account_roles_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'gl_account_roles_gl_account_fk',
      columns: [t.tenantId, t.organizationId, t.glAccountId],
      foreignColumns: [glAccounts.tenantId, glAccounts.organizationId, glAccounts.id],
    }),
    foreignKey({
      name: 'gl_account_roles_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('gl_account_roles_tenant_org_account_idx').on(
      t.tenantId,
      t.organizationId,
      t.glAccountId,
    ),
    check('gl_account_roles_role_key_check', sql`${t.roleKey} ~ '^[a-z][a-z0-9_]*$'`),
  ],
);

/** Which account a record of another module posts to. `ownerId` has no foreign key: the owner is elsewhere. */
export const glAccountLinks = appSchema.table(
  'gl_account_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    ownerType: text('owner_type').notNull(),
    ownerId: uuid('owner_id').notNull(),
    purpose: text('purpose').notNull(),
    glAccountId: uuid('gl_account_id').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('gl_account_links_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('gl_account_links_tenant_org_owner_purpose_unique').on(
      t.tenantId,
      t.organizationId,
      t.ownerType,
      t.ownerId,
      t.purpose,
    ),
    foreignKey({
      name: 'gl_account_links_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'gl_account_links_gl_account_fk',
      columns: [t.tenantId, t.organizationId, t.glAccountId],
      foreignColumns: [glAccounts.tenantId, glAccounts.organizationId, glAccounts.id],
    }),
    index('gl_account_links_tenant_org_account_idx').on(
      t.tenantId,
      t.organizationId,
      t.glAccountId,
    ),
    check('gl_account_links_version_check', sql`${t.version} >= 1`),
    check('gl_account_links_owner_type_check', sql`${t.ownerType} ~ '^[a-z][a-z0-9_]*$'`),
    check('gl_account_links_purpose_check', sql`${t.purpose} ~ '^[a-z][a-z0-9_]*$'`),
  ],
);

/** One posting: the header. One per (event, generation, revision). Append-only; there is no draft state. */
export const journals = appSchema.table(
  'journals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    generation: integer('generation').notNull(),
    postingEventId: uuid('posting_event_id').notNull(),
    revision: integer('revision').notNull().default(1),
    /** JV-{FY}-{seq:05}, on live books only (with seq and fiscalYear). */
    number: text('number'),
    seq: bigint('seq', { mode: 'number' }),
    fiscalYear: text('fiscal_year'),
    fiscalPeriodId: uuid('fiscal_period_id'),
    accountingDate: date('accounting_date', { mode: 'string' }).notNull(),
    documentDate: date('document_date', { mode: 'string' }).notNull(),
    journalType: text('journal_type', { enum: JOURNAL_TYPES }).notNull(),
    reversesJournalId: uuid('reverses_journal_id'),
    /** Plain uuid here; unit F06 adds journals_rule_set_fk in 0545. */
    ruleSetId: uuid('rule_set_id'),
    sourceType: text('source_type').notNull(),
    sourceId: uuid('source_id').notNull(),
    sourceNumber: text('source_number'),
    memo: text('memo'),
    /** Sum of the debit lines. */
    totalNpr: money('total_npr').notNull(),
    /** Null for a system actor. */
    postedBy: uuid('posted_by'),
    createdAt: createdAt(),
    /** The creating transaction (pg_current_xact_id()); journal_lines_same_transaction compares it. Not inserted. */
    createdXid: xid8('created_xid')
      .notNull()
      .default(sql`pg_current_xact_id()`),
  },
  (t) => [
    unique('journals_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('journals_tenant_org_event_generation_revision_unique').on(
      t.tenantId,
      t.organizationId,
      t.postingEventId,
      t.generation,
      t.revision,
    ),
    unique('journals_tenant_reverses_unique').on(t.tenantId, t.reversesJournalId),
    unique('journals_tenant_org_number_unique').on(t.tenantId, t.organizationId, t.number),
    unique('journals_tenant_org_fy_seq_unique').on(
      t.tenantId,
      t.organizationId,
      t.fiscalYear,
      t.seq,
    ),
    unique('journals_tenant_org_id_date_generation_unique').on(
      t.tenantId,
      t.organizationId,
      t.id,
      t.accountingDate,
      t.generation,
    ),
    foreignKey({
      name: 'journals_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'journals_posting_event_fk',
      columns: [t.tenantId, t.organizationId, t.postingEventId],
      foreignColumns: [postingEvents.tenantId, postingEvents.organizationId, postingEvents.id],
    }),
    foreignKey({
      name: 'journals_fiscal_period_fk',
      columns: [t.tenantId, t.organizationId, t.fiscalPeriodId],
      foreignColumns: [fiscalPeriods.tenantId, fiscalPeriods.organizationId, fiscalPeriods.id],
    }),
    foreignKey({
      name: 'journals_reverses_journal_fk',
      columns: [t.tenantId, t.organizationId, t.reversesJournalId],
      foreignColumns: [t.tenantId, t.organizationId, t.id],
    }),
    foreignKey({
      name: 'journals_posted_by_user_fk',
      columns: [t.tenantId, t.postedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('journals_tenant_org_generation_date_idx').on(
      t.tenantId,
      t.organizationId,
      t.generation,
      t.accountingDate,
    ),
    index('journals_tenant_org_generation_type_idx').on(
      t.tenantId,
      t.organizationId,
      t.generation,
      t.journalType,
    ),
    index('journals_tenant_org_source_idx').on(
      t.tenantId,
      t.organizationId,
      t.sourceType,
      t.sourceId,
    ),
    check(
      'journals_journal_type_check',
      sql`${t.journalType} in ('system', 'manual', 'opening', 'reversal', 'revaluation', 'depreciation', 'payroll', 'closing')`,
    ),
    check('journals_generation_check', sql`${t.generation} >= 1`),
    check('journals_revision_check', sql`${t.revision} >= 1`),
    check('journals_total_npr_check', sql`${t.totalNpr} > 0 AND ${t.totalNpr} <> 'NaN'`),
    check(
      'journals_number_complete_check',
      sql`(${t.number} IS NULL) = (${t.seq} IS NULL) AND (${t.number} IS NULL) = (${t.fiscalYear} IS NULL)`,
    ),
    check(
      'journals_number_format_check',
      sql`${t.number} IS NULL OR (${t.number} LIKE 'JV-%' AND ${t.seq} >= 1)`,
    ),
    check(
      'journals_reversal_check',
      sql`${t.reversesJournalId} IS NULL OR ${t.journalType} = 'reversal'`,
    ),
  ],
);

/**
 * One debit or credit line of a journal. Exactly one of `debitNpr` and `creditNpr` is above zero and the other is
 * exactly zero. `accountingDate` and `generation` equal the header's (journal_lines_journal_fk). Append-only.
 */
export const journalLines = appSchema.table(
  'journal_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    journalId: uuid('journal_id').notNull(),
    lineNo: integer('line_no').notNull(),
    glAccountId: uuid('gl_account_id').notNull(),
    debitNpr: money('debit_npr').notNull().default('0'),
    creditNpr: money('credit_npr').notNull().default('0'),
    currency: char('currency', { length: 3 }).notNull(),
    /** Document-currency amount, never negative; 0 on a pure NPR difference line. */
    amount: money('amount').notNull(),
    /** NPR per unit of `currency`; 1 for NPR. */
    fxRate: numeric('fx_rate', { precision: 18, scale: 6 }).notNull(),
    componentKey: text('component_key'),
    accountingDate: date('accounting_date', { mode: 'string' }).notNull(),
    generation: integer('generation').notNull(),
    customerPartyId: uuid('customer_party_id'),
    /** Always 'customer' (stored generated), so journal_lines_customer_party_fk refuses a vendor. Not inserted. */
    customerPartyKind: text('customer_party_kind').generatedAlwaysAs(sql`'customer'`),
    vendorPartyId: uuid('vendor_party_id'),
    /** Always 'vendor' (stored generated), so journal_lines_vendor_party_fk refuses a customer. Not inserted. */
    vendorPartyKind: text('vendor_party_kind').generatedAlwaysAs(sql`'vendor'`),
    /** Plain uuid here; unit F16 adds journal_lines_employee_fk in 0605. */
    employeeId: uuid('employee_id'),
    projectId: uuid('project_id'),
    costCenterId: uuid('cost_center_id'),
    departmentId: uuid('department_id'),
    taxCodeId: uuid('tax_code_id'),
    withholdingCodeId: uuid('withholding_code_id'),
    bankAccountId: uuid('bank_account_id'),
    /** Plain uuid here; unit F17 adds journal_lines_cash_account_fk in 0586. */
    cashAccountId: uuid('cash_account_id'),
    /** Plain uuid here; unit F23 adds journal_lines_asset_fk in 0590. */
    assetId: uuid('asset_id'),
    openItemId: uuid('open_item_id'),
    memo: text('memo'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('journal_lines_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('journal_lines_tenant_org_journal_line_no_unique').on(
      t.tenantId,
      t.organizationId,
      t.journalId,
      t.lineNo,
    ),
    foreignKey({
      name: 'journal_lines_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'journal_lines_gl_account_fk',
      columns: [t.tenantId, t.organizationId, t.glAccountId],
      foreignColumns: [glAccounts.tenantId, glAccounts.organizationId, glAccounts.id],
    }),
    foreignKey({
      name: 'journal_lines_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'journal_lines_cost_center_fk',
      columns: [t.tenantId, t.organizationId, t.costCenterId],
      foreignColumns: [costCenters.tenantId, costCenters.organizationId, costCenters.id],
    }),
    foreignKey({
      name: 'journal_lines_department_fk',
      columns: [t.tenantId, t.organizationId, t.departmentId],
      foreignColumns: [departments.tenantId, departments.organizationId, departments.id],
    }),
    foreignKey({
      name: 'journal_lines_tax_code_fk',
      columns: [t.tenantId, t.taxCodeId],
      foreignColumns: [taxCodes.tenantId, taxCodes.id],
    }),
    foreignKey({
      name: 'journal_lines_withholding_code_fk',
      columns: [t.tenantId, t.withholdingCodeId],
      foreignColumns: [withholdingCodes.tenantId, withholdingCodes.id],
    }),
    foreignKey({
      name: 'journal_lines_bank_account_fk',
      columns: [t.tenantId, t.organizationId, t.bankAccountId],
      foreignColumns: [
        companyBankAccounts.tenantId,
        companyBankAccounts.organizationId,
        companyBankAccounts.id,
      ],
    }),
    foreignKey({
      name: 'journal_lines_open_item_fk',
      columns: [t.tenantId, t.organizationId, t.openItemId],
      foreignColumns: [openItems.tenantId, openItems.organizationId, openItems.id],
    }),
    foreignKey({
      name: 'journal_lines_journal_fk',
      columns: [t.tenantId, t.organizationId, t.journalId, t.accountingDate, t.generation],
      foreignColumns: [
        journals.tenantId,
        journals.organizationId,
        journals.id,
        journals.accountingDate,
        journals.generation,
      ],
    }),
    foreignKey({
      name: 'journal_lines_customer_party_fk',
      columns: [t.tenantId, t.customerPartyId, t.customerPartyKind],
      foreignColumns: [partyRoles.tenantId, partyRoles.partyId, partyRoles.role],
    }),
    foreignKey({
      name: 'journal_lines_vendor_party_fk',
      columns: [t.tenantId, t.vendorPartyId, t.vendorPartyKind],
      foreignColumns: [partyRoles.tenantId, partyRoles.partyId, partyRoles.role],
    }),
    index('journal_lines_tenant_org_account_date_idx').on(
      t.tenantId,
      t.organizationId,
      t.glAccountId,
      t.accountingDate,
    ),
    index('journal_lines_tenant_customer_party_idx').on(t.tenantId, t.customerPartyId),
    index('journal_lines_tenant_vendor_party_idx').on(t.tenantId, t.vendorPartyId),
    index('journal_lines_tenant_org_open_item_idx').on(t.tenantId, t.organizationId, t.openItemId),
    index('journal_lines_tenant_org_project_idx').on(t.tenantId, t.organizationId, t.projectId),
    check(
      'journal_lines_amounts_check',
      sql`(${t.debitNpr} > 0 AND ${t.creditNpr} = 0) OR (${t.creditNpr} > 0 AND ${t.debitNpr} = 0)`,
    ),
    check(
      'journal_lines_finite_check',
      sql`${t.debitNpr} <> 'NaN' AND ${t.creditNpr} <> 'NaN' AND ${t.amount} <> 'NaN' AND ${t.fxRate} <> 'NaN'`,
    ),
    check('journal_lines_amount_check', sql`${t.amount} >= 0`),
    check('journal_lines_fx_rate_check', sql`${t.fxRate} > 0`),
    check('journal_lines_currency_check', sql`${t.currency} in ('NPR', 'INR', 'USD')`),
    check('journal_lines_line_no_check', sql`${t.lineNo} >= 1`),
    check(
      'journal_lines_party_check',
      sql`${t.customerPartyId} IS NULL OR ${t.vendorPartyId} IS NULL`,
    ),
  ],
);
