// Finance schema file, filled by F25 (P7). Created empty by F00 so no later unit edits packages/db/src/index.ts.
// Drizzle tables for migration 0645_period_close: the period close checklist, its items, and the balances stored at
// each hard close. The SQL is the source of truth; period-close-schema.test.ts compares the two. Not modelled here:
// the append-only trigger and the REVOKE on period_balances. fiscal_year_closes lives in gl-periods.ts.
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  integer,
  jsonb,
  numeric,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { glAccounts } from './gl.js';
import { fiscalPeriods } from './gl-periods.js';
import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';

const money = (name: string) => numeric(name, { precision: 18, scale: 2 });

export const PERIOD_CLOSE_CHECKLIST_STATUSES = ['open', 'complete'] as const;
export const PERIOD_CLOSE_ITEM_STATES = ['open', 'done', 'waived'] as const;
export const PERIOD_CLOSE_ITEM_KEY_VALUES = [
  'unposted_events',
  'posting_exceptions',
  'pending_manual_journals',
  'bank_reconciliations',
  'ar_tie_out',
  'ap_tie_out',
  'vat_return_prepared',
  'payroll_run_locked',
  'depreciation_posted',
  'revaluation_posted',
  'inventory',
] as const;

export const periodCloseChecklists = appSchema.table(
  'period_close_checklists',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    fiscalPeriodId: uuid('fiscal_period_id').notNull(),
    status: text('status', { enum: PERIOD_CLOSE_CHECKLIST_STATUSES }).notNull().default('open'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'period_close_checklists_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    unique('period_close_checklists_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'period_close_checklists_fiscal_period_fk',
      columns: [t.tenantId, t.organizationId, t.fiscalPeriodId],
      foreignColumns: [fiscalPeriods.tenantId, fiscalPeriods.organizationId, fiscalPeriods.id],
    }),
    check('period_close_checklists_status_check', sql`${t.status} in ('open', 'complete')`),
    check('period_close_checklists_version_check', sql`${t.version} >= 1`),
    unique('period_close_checklists_tenant_org_period_unique').on(
      t.tenantId,
      t.organizationId,
      t.fiscalPeriodId,
    ),
  ],
);

export const periodCloseItems = appSchema.table(
  'period_close_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    checklistId: uuid('checklist_id').notNull(),
    key: text('key', { enum: PERIOD_CLOSE_ITEM_KEY_VALUES }).notNull(),
    /** The last answer of the close check: { ok, blockers, detail, link? } (CloseCheckResult). */
    checkResult: jsonb('check_result')
      .notNull()
      .default(sql`'{}'::jsonb`),
    blockerCount: integer('blocker_count').notNull().default(0),
    state: text('state', { enum: PERIOD_CLOSE_ITEM_STATES }).notNull().default('open'),
    signedBy: uuid('signed_by'),
    signedAt: timestamp('signed_at', { withTimezone: true }),
    /** Optional on sign, required on waive. */
    note: text('note'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'period_close_items_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    unique('period_close_items_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'period_close_items_checklist_fk',
      columns: [t.tenantId, t.organizationId, t.checklistId],
      foreignColumns: [
        periodCloseChecklists.tenantId,
        periodCloseChecklists.organizationId,
        periodCloseChecklists.id,
      ],
    }),
    check(
      'period_close_items_key_check',
      sql`${t.key} in ('unposted_events', 'posting_exceptions', 'pending_manual_journals', 'bank_reconciliations', 'ar_tie_out', 'ap_tie_out', 'vat_return_prepared', 'payroll_run_locked', 'depreciation_posted', 'revaluation_posted', 'inventory')`,
    ),
    check('period_close_items_state_check', sql`${t.state} in ('open', 'done', 'waived')`),
    foreignKey({
      name: 'period_close_items_signed_by_user_fk',
      columns: [t.tenantId, t.signedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('period_close_items_version_check', sql`${t.version} >= 1`),
    unique('period_close_items_tenant_org_checklist_key_unique').on(
      t.tenantId,
      t.organizationId,
      t.checklistId,
      t.key,
    ),
    check(
      'period_close_items_signed_check',
      sql`(${t.state} = 'open') = (${t.signedAt} IS NULL) AND (${t.signedAt} IS NULL) = (${t.signedBy} IS NULL)`,
    ),
    check(
      'period_close_items_waived_check',
      sql`${t.state} <> 'waived' OR (${t.note} IS NOT NULL AND btrim(${t.note}) <> '')`,
    ),
  ],
);

export const periodBalances = appSchema.table(
  'period_balances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    fiscalPeriodId: uuid('fiscal_period_id').notNull(),
    glAccountId: uuid('gl_account_id').notNull(),
    revision: integer('revision').notNull().default(1),
    /** Signed: debit positive. */
    openingNpr: money('opening_npr').notNull(),
    debitNpr: money('debit_npr').notNull(),
    creditNpr: money('credit_npr').notNull(),
    /** Signed: debit positive. */
    closingNpr: money('closing_npr').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'period_balances_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    unique('period_balances_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'period_balances_fiscal_period_fk',
      columns: [t.tenantId, t.organizationId, t.fiscalPeriodId],
      foreignColumns: [fiscalPeriods.tenantId, fiscalPeriods.organizationId, fiscalPeriods.id],
    }),
    foreignKey({
      name: 'period_balances_gl_account_fk',
      columns: [t.tenantId, t.organizationId, t.glAccountId],
      foreignColumns: [glAccounts.tenantId, glAccounts.organizationId, glAccounts.id],
    }),
    unique('period_balances_tenant_org_period_account_revision_unique').on(
      t.tenantId,
      t.organizationId,
      t.fiscalPeriodId,
      t.glAccountId,
      t.revision,
    ),
    check('period_balances_revision_check', sql`${t.revision} >= 1`),
    check(
      'period_balances_sum_check',
      sql`${t.closingNpr} = ${t.openingNpr} + ${t.debitNpr} - ${t.creditNpr}`,
    ),
  ],
);
