// Finance schema file, filled by F24 (P7). Created empty by F00 so no later unit edits packages/db/src/index.ts.
// asset_depreciation_runs, asset_depreciation_lines, asset_disposals (0625, P7 unit F24).
import { sql } from 'drizzle-orm';
import {
  boolean,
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

import { approvalRequests } from './approvals.js';
import { assetClasses, fixedAssets } from './assets.js';
import { companyBankAccounts } from './company-accounts.js';
import { costCenters } from './cost-centers.js';
import { fiscalPeriods } from './gl-periods.js';
import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';

export const ASSET_DEPRECIATION_RUN_STATUSES = [
  'draft',
  'pending_approval',
  'posted',
  'reversed',
] as const;
export const ASSET_DISPOSAL_KINDS = ['sale', 'scrap', 'loss'] as const;
export const ASSET_DISPOSAL_STATUSES = ['draft', 'pending_approval', 'posted', 'rejected'] as const;

/** One depreciation calculation for one fiscal period of one entity. */
export const assetDepreciationRuns = appSchema.table(
  'asset_depreciation_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    fiscalPeriodId: uuid('fiscal_period_id').notNull(),
    status: text('status', { enum: ASSET_DEPRECIATION_RUN_STATUSES }).notNull().default('draft'),
    isTrial: boolean('is_trial').notNull(),
    approvalRequestId: uuid('approval_request_id'),
    preparedBy: uuid('prepared_by').notNull(),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    totalNpr: numeric('total_npr', { precision: 18, scale: 2 }).notNull().default('0'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('asset_depreciation_runs_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'asset_depreciation_runs_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'asset_depreciation_runs_fiscal_period_fk',
      columns: [t.tenantId, t.organizationId, t.fiscalPeriodId],
      foreignColumns: [fiscalPeriods.tenantId, fiscalPeriods.organizationId, fiscalPeriods.id],
    }),
    foreignKey({
      name: 'asset_depreciation_runs_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.approvalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    foreignKey({
      name: 'asset_depreciation_runs_prepared_by_user_fk',
      columns: [t.tenantId, t.preparedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    uniqueIndex('asset_depreciation_runs_tenant_org_period_live_unique')
      .on(t.tenantId, t.organizationId, t.fiscalPeriodId)
      .where(sql`${t.status} in ('pending_approval', 'posted')`),
    uniqueIndex('asset_depreciation_runs_tenant_org_period_draft_unique')
      .on(t.tenantId, t.organizationId, t.fiscalPeriodId)
      .where(sql`${t.status} = 'draft'`),
    check(
      'asset_depreciation_runs_status_check',
      sql`${t.status} in ('draft', 'pending_approval', 'posted', 'reversed')`,
    ),
    check('asset_depreciation_runs_version_check', sql`${t.version} >= 1`),
    check(
      'asset_depreciation_runs_posted_check',
      sql`(${t.status} in ('posted', 'reversed')) = (${t.postedAt} IS NOT NULL)`,
    ),
    check('asset_depreciation_runs_total_check', sql`${t.totalNpr} >= 0`),
  ],
);

/** One asset's depreciation in one run. */
export const assetDepreciationLines = appSchema.table(
  'asset_depreciation_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    runId: uuid('run_id').notNull(),
    assetId: uuid('asset_id').notNull(),
    assetClassId: uuid('asset_class_id').notNull(),
    costCenterId: uuid('cost_center_id'),
    openingNbv: numeric('opening_nbv', { precision: 18, scale: 2 }).notNull(),
    amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
    closingNbv: numeric('closing_nbv', { precision: 18, scale: 2 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('asset_depreciation_lines_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'asset_depreciation_lines_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'asset_depreciation_lines_run_fk',
      columns: [t.tenantId, t.organizationId, t.runId],
      foreignColumns: [
        assetDepreciationRuns.tenantId,
        assetDepreciationRuns.organizationId,
        assetDepreciationRuns.id,
      ],
    }).onDelete('cascade'),
    foreignKey({
      name: 'asset_depreciation_lines_asset_fk',
      columns: [t.tenantId, t.organizationId, t.assetId],
      foreignColumns: [fixedAssets.tenantId, fixedAssets.organizationId, fixedAssets.id],
    }),
    foreignKey({
      name: 'asset_depreciation_lines_asset_class_fk',
      columns: [t.tenantId, t.organizationId, t.assetClassId],
      foreignColumns: [assetClasses.tenantId, assetClasses.organizationId, assetClasses.id],
    }),
    foreignKey({
      name: 'asset_depreciation_lines_cost_center_fk',
      columns: [t.tenantId, t.organizationId, t.costCenterId],
      foreignColumns: [costCenters.tenantId, costCenters.organizationId, costCenters.id],
    }),
    unique('asset_depreciation_lines_tenant_org_run_asset_unique').on(
      t.tenantId,
      t.organizationId,
      t.runId,
      t.assetId,
    ),
    index('asset_depreciation_lines_tenant_org_asset_idx').on(
      t.tenantId,
      t.organizationId,
      t.assetId,
    ),
    check(
      'asset_depreciation_lines_amounts_check',
      sql`${t.amount} >= 0 AND ${t.closingNbv} = ${t.openingNbv} - ${t.amount} AND ${t.closingNbv} >= 0`,
    ),
  ],
);

/** A request to take one asset off the books (sale, scrap or loss). */
export const assetDisposals = appSchema.table(
  'asset_disposals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    assetId: uuid('asset_id').notNull(),
    disposedOn: date('disposed_on', { mode: 'string' }).notNull(),
    kind: text('kind', { enum: ASSET_DISPOSAL_KINDS }).notNull(),
    proceeds: numeric('proceeds', { precision: 18, scale: 2 }).notNull().default('0'),
    proceedsBankAccountId: uuid('proceeds_bank_account_id'),
    approvalRequestId: uuid('approval_request_id'),
    status: text('status', { enum: ASSET_DISPOSAL_STATUSES }).notNull().default('draft'),
    requestedBy: uuid('requested_by').notNull(),
    nbvNpr: numeric('nbv_npr', { precision: 18, scale: 2 }),
    gainLossNpr: numeric('gain_loss_npr', { precision: 18, scale: 2 }),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('asset_disposals_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'asset_disposals_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'asset_disposals_asset_fk',
      columns: [t.tenantId, t.organizationId, t.assetId],
      foreignColumns: [fixedAssets.tenantId, fixedAssets.organizationId, fixedAssets.id],
    }),
    foreignKey({
      name: 'asset_disposals_proceeds_bank_account_fk',
      columns: [t.tenantId, t.organizationId, t.proceedsBankAccountId],
      foreignColumns: [
        companyBankAccounts.tenantId,
        companyBankAccounts.organizationId,
        companyBankAccounts.id,
      ],
    }),
    foreignKey({
      name: 'asset_disposals_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.approvalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    foreignKey({
      name: 'asset_disposals_requested_by_user_fk',
      columns: [t.tenantId, t.requestedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    uniqueIndex('asset_disposals_tenant_org_asset_live_unique')
      .on(t.tenantId, t.organizationId, t.assetId)
      .where(sql`${t.status} in ('pending_approval', 'posted')`),
    check('asset_disposals_kind_check', sql`${t.kind} in ('sale', 'scrap', 'loss')`),
    check(
      'asset_disposals_status_check',
      sql`${t.status} in ('draft', 'pending_approval', 'posted', 'rejected')`,
    ),
    check('asset_disposals_version_check', sql`${t.version} >= 1`),
    check(
      'asset_disposals_proceeds_check',
      sql`${t.proceeds} >= 0 AND (${t.kind} = 'sale' OR ${t.proceeds} = 0)`,
    ),
    check(
      'asset_disposals_posted_check',
      sql`(${t.status} = 'posted') = (${t.postedAt} IS NOT NULL)`,
    ),
  ],
);
