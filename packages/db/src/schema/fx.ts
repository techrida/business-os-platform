// Finance schema file, filled by F22 (P7). Created empty by F00 so no later unit edits packages/db/src/index.ts.
// fx_rate_corrections (0620), fx_revaluation_runs and fx_revaluation_lines (0621), P7 unit F22.
import { sql } from 'drizzle-orm';
import {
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
import { companyBankAccounts } from './company-accounts.js';
import { fxRates } from './config.js';
import { fiscalPeriods } from './gl-periods.js';
import { users } from './identity.js';
import { openItems } from './ledger.js';
import { appSchema, organizations, tenants } from './platform.js';

export const FX_RATE_CORRECTION_STATUSES = ['pending_approval', 'applied', 'rejected'] as const;
export const FX_REVALUATION_RUN_STATUSES = [
  'draft',
  'pending_approval',
  'posted',
  'reversed',
] as const;
export const FX_REVALUATION_CURRENCIES = ['INR', 'USD'] as const;

/** One element of fx_revaluation_runs.rates: the rate row a run used for one currency. */
export interface FxRevaluationRateJson {
  currency: 'INR' | 'USD';
  rateNpr: string;
  fxRateId: string;
}

/** A request to replace a saved exchange rate, waiting for or past its approval. */
export const fxRateCorrections = appSchema.table(
  'fx_rate_corrections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    fxRateId: uuid('fx_rate_id').notNull(),
    newRateNpr: numeric('new_rate_npr', { precision: 18, scale: 6 }).notNull(),
    reason: text('reason').notNull(),
    status: text('status', { enum: FX_RATE_CORRECTION_STATUSES })
      .notNull()
      .default('pending_approval'),
    approvalRequestId: uuid('approval_request_id'),
    requestedBy: uuid('requested_by').notNull(),
    appliedAt: timestamp('applied_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('fx_rate_corrections_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'fx_rate_corrections_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'fx_rate_corrections_fx_rate_fk',
      columns: [t.tenantId, t.fxRateId],
      foreignColumns: [fxRates.tenantId, fxRates.id],
    }),
    foreignKey({
      name: 'fx_rate_corrections_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.approvalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    foreignKey({
      name: 'fx_rate_corrections_requested_by_user_fk',
      columns: [t.tenantId, t.requestedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('fx_rate_corrections_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
    uniqueIndex('fx_rate_corrections_tenant_rate_pending_unique')
      .on(t.tenantId, t.fxRateId)
      .where(sql`${t.status} = 'pending_approval'`),
    check(
      'fx_rate_corrections_status_check',
      sql`${t.status} in ('pending_approval', 'applied', 'rejected')`,
    ),
    check('fx_rate_corrections_version_check', sql`${t.version} >= 1`),
    check('fx_rate_corrections_new_rate_check', sql`${t.newRateNpr} > 0`),
    check('fx_rate_corrections_reason_check', sql`btrim(${t.reason}) <> ''`),
    check(
      'fx_rate_corrections_applied_check',
      sql`(${t.status} = 'applied') = (${t.appliedAt} IS NOT NULL)`,
    ),
  ],
);

/** One currency revaluation of one fiscal period of one entity. */
export const fxRevaluationRuns = appSchema.table(
  'fx_revaluation_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    fiscalPeriodId: uuid('fiscal_period_id').notNull(),
    asOfDate: date('as_of_date', { mode: 'string' }).notNull(),
    rates: jsonb('rates').$type<FxRevaluationRateJson[]>().notNull(),
    status: text('status', { enum: FX_REVALUATION_RUN_STATUSES }).notNull().default('draft'),
    approvalRequestId: uuid('approval_request_id'),
    preparedBy: uuid('prepared_by').notNull(),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    reversedAt: timestamp('reversed_at', { withTimezone: true }),
    totalGainNpr: numeric('total_gain_npr', { precision: 18, scale: 2 }).notNull().default('0'),
    totalLossNpr: numeric('total_loss_npr', { precision: 18, scale: 2 }).notNull().default('0'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('fx_revaluation_runs_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'fx_revaluation_runs_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'fx_revaluation_runs_fiscal_period_fk',
      columns: [t.tenantId, t.organizationId, t.fiscalPeriodId],
      foreignColumns: [fiscalPeriods.tenantId, fiscalPeriods.organizationId, fiscalPeriods.id],
    }),
    foreignKey({
      name: 'fx_revaluation_runs_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.approvalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    foreignKey({
      name: 'fx_revaluation_runs_prepared_by_user_fk',
      columns: [t.tenantId, t.preparedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    uniqueIndex('fx_revaluation_runs_tenant_org_period_live_unique')
      .on(t.tenantId, t.organizationId, t.fiscalPeriodId)
      .where(sql`${t.status} in ('pending_approval', 'posted', 'reversed')`),
    uniqueIndex('fx_revaluation_runs_tenant_org_period_draft_unique')
      .on(t.tenantId, t.organizationId, t.fiscalPeriodId)
      .where(sql`${t.status} = 'draft'`),
    check(
      'fx_revaluation_runs_status_check',
      sql`${t.status} in ('draft', 'pending_approval', 'posted', 'reversed')`,
    ),
    check('fx_revaluation_runs_version_check', sql`${t.version} >= 1`),
    check(
      'fx_revaluation_runs_posted_check',
      sql`(${t.status} in ('posted', 'reversed')) = (${t.postedAt} IS NOT NULL)`,
    ),
    check(
      'fx_revaluation_runs_reversed_check',
      sql`(${t.status} = 'reversed') = (${t.reversedAt} IS NOT NULL)`,
    ),
    check(
      'fx_revaluation_runs_totals_check',
      sql`${t.totalGainNpr} >= 0 AND ${t.totalLossNpr} >= 0`,
    ),
  ],
);

/** One open foreign item or foreign bank balance in a revaluation run. */
export const fxRevaluationLines = appSchema.table(
  'fx_revaluation_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    runId: uuid('run_id').notNull(),
    openItemId: uuid('open_item_id'),
    bankAccountId: uuid('bank_account_id'),
    currency: char('currency', { length: 3, enum: FX_REVALUATION_CURRENCIES }).notNull(),
    openAmount: numeric('open_amount', { precision: 18, scale: 2 }).notNull(),
    carryingNpr: numeric('carrying_npr', { precision: 18, scale: 2 }).notNull(),
    revaluedNpr: numeric('revalued_npr', { precision: 18, scale: 2 }).notNull(),
    differenceNpr: numeric('difference_npr', { precision: 18, scale: 2 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('fx_revaluation_lines_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'fx_revaluation_lines_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'fx_revaluation_lines_run_fk',
      columns: [t.tenantId, t.organizationId, t.runId],
      foreignColumns: [
        fxRevaluationRuns.tenantId,
        fxRevaluationRuns.organizationId,
        fxRevaluationRuns.id,
      ],
    }).onDelete('cascade'),
    foreignKey({
      name: 'fx_revaluation_lines_open_item_fk',
      columns: [t.tenantId, t.organizationId, t.openItemId],
      foreignColumns: [openItems.tenantId, openItems.organizationId, openItems.id],
    }),
    foreignKey({
      name: 'fx_revaluation_lines_bank_account_fk',
      columns: [t.tenantId, t.organizationId, t.bankAccountId],
      foreignColumns: [
        companyBankAccounts.tenantId,
        companyBankAccounts.organizationId,
        companyBankAccounts.id,
      ],
    }),
    index('fx_revaluation_lines_tenant_org_run_idx').on(t.tenantId, t.organizationId, t.runId),
    check(
      'fx_revaluation_lines_subject_check',
      sql`num_nonnulls(${t.openItemId}, ${t.bankAccountId}) = 1`,
    ),
    check('fx_revaluation_lines_currency_check', sql`${t.currency} in ('INR', 'USD')`),
    check(
      'fx_revaluation_lines_difference_check',
      sql`${t.differenceNpr} = ${t.revaluedNpr} - ${t.carryingNpr}`,
    ),
  ],
);

export type FxRateCorrectionRow = typeof fxRateCorrections.$inferSelect;
export type FxRevaluationRunRow = typeof fxRevaluationRuns.$inferSelect;
export type FxRevaluationLineRow = typeof fxRevaluationLines.$inferSelect;
