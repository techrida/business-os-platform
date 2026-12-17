// Drizzle tables for migration 0350_posting_contract (P7 unit F01): fiscal_years and fiscal_periods, the Nepali
// fiscal year and its twelve months with AD boundaries stored when the year is created. The SQL is the source of
// truth; posting-contract-schema.test.ts compares the two. Not modelled here: the EXCLUDE constraints
// fiscal_years_no_overlap and fiscal_periods_no_overlap (Drizzle has no EXCLUDE). F25 (0645) added closing_journal_id and fiscal_year_closes.
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  type PgTableExtraConfigValue,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { approvalRequests } from './approvals.js';
import { journals } from './gl.js';
import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';

export const FISCAL_YEAR_STATUSES = ['open', 'closed'] as const;
export const FISCAL_PERIOD_STATUSES = ['open', 'soft_closed', 'hard_closed'] as const;

export const fiscalYears = appSchema.table(
  'fiscal_years',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    /** The Nepali fiscal year as fiscalYearOf returns it, for example 2083/84. */
    label: text('label').notNull(),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    endDate: date('end_date', { mode: 'string' }).notNull(),
    status: text('status', { enum: FISCAL_YEAR_STATUSES }).notNull().default('open'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedBy: uuid('closed_by'),
    /** The journal of the current year close (0645). Set by the poster when the finance.year.closed event posts; null after a reopen. */
    closingJournalId: uuid('closing_journal_id'),
    createdBy: uuid('created_by'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'fiscal_years_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    unique('fiscal_years_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    check('fiscal_years_status_check', sql`${t.status} in ('open', 'closed')`),
    foreignKey({
      name: 'fiscal_years_closed_by_user_fk',
      columns: [t.tenantId, t.closedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'fiscal_years_closing_journal_fk',
      columns: [t.tenantId, t.organizationId, t.closingJournalId],
      foreignColumns: [journals.tenantId, journals.organizationId, journals.id],
    }),
    foreignKey({
      name: 'fiscal_years_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('fiscal_years_version_check', sql`${t.version} >= 1`),
    unique('fiscal_years_tenant_org_label_unique').on(t.tenantId, t.organizationId, t.label),
    check('fiscal_years_label_check', sql`${t.label} ~ '^[0-9]{4}/[0-9]{2}$'`),
    check('fiscal_years_dates_check', sql`${t.endDate} > ${t.startDate}`),
    check(
      'fiscal_years_closed_check',
      sql`(${t.status} = 'closed') = (${t.closedAt} IS NOT NULL AND ${t.closedBy} IS NOT NULL)`,
    ),
  ],
);

export const fiscalPeriods = appSchema.table(
  'fiscal_periods',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    fiscalYearId: uuid('fiscal_year_id').notNull(),
    /** 1 (Shrawan) to 12 (Asar). */
    periodNo: smallint('period_no').notNull(),
    bsYear: smallint('bs_year').notNull(),
    /** 1 = Baisakh ... 12 = Chaitra, as BsDate.month. */
    bsMonth: smallint('bs_month').notNull(),
    name: text('name').notNull(),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    endDate: date('end_date', { mode: 'string' }).notNull(),
    status: text('status', { enum: FISCAL_PERIOD_STATUSES }).notNull().default('open'),
    softClosedAt: timestamp('soft_closed_at', { withTimezone: true }),
    softClosedBy: uuid('soft_closed_by'),
    hardClosedAt: timestamp('hard_closed_at', { withTimezone: true }),
    hardClosedBy: uuid('hard_closed_by'),
    reopenRequestId: uuid('reopen_request_id'),
    lastReopenReason: text('last_reopen_reason'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'fiscal_periods_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    unique('fiscal_periods_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'fiscal_periods_fiscal_year_fk',
      columns: [t.tenantId, t.organizationId, t.fiscalYearId],
      foreignColumns: [fiscalYears.tenantId, fiscalYears.organizationId, fiscalYears.id],
    }),
    check(
      'fiscal_periods_status_check',
      sql`${t.status} in ('open', 'soft_closed', 'hard_closed')`,
    ),
    foreignKey({
      name: 'fiscal_periods_soft_closed_by_user_fk',
      columns: [t.tenantId, t.softClosedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'fiscal_periods_hard_closed_by_user_fk',
      columns: [t.tenantId, t.hardClosedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'fiscal_periods_reopen_request_fk',
      columns: [t.tenantId, t.organizationId, t.reopenRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    check('fiscal_periods_version_check', sql`${t.version} >= 1`),
    unique('fiscal_periods_tenant_org_year_period_no_unique').on(
      t.tenantId,
      t.organizationId,
      t.fiscalYearId,
      t.periodNo,
    ),
    check('fiscal_periods_period_no_check', sql`${t.periodNo} BETWEEN 1 AND 12`),
    check('fiscal_periods_bs_month_check', sql`${t.bsMonth} BETWEEN 1 AND 12`),
    check('fiscal_periods_dates_check', sql`${t.endDate} >= ${t.startDate}`),
    check(
      'fiscal_periods_soft_closed_check',
      sql`(${t.status} = 'open') = (${t.softClosedAt} IS NULL) AND (${t.softClosedAt} IS NULL) = (${t.softClosedBy} IS NULL)`,
    ),
    check(
      'fiscal_periods_hard_closed_check',
      sql`(${t.status} = 'hard_closed') = (${t.hardClosedAt} IS NOT NULL) AND (${t.hardClosedAt} IS NULL) = (${t.hardClosedBy} IS NULL)`,
    ),
    index('fiscal_periods_tenant_org_start_idx').on(t.tenantId, t.organizationId, t.startDate),
  ],
);
export const fiscalYearCloses = appSchema.table(
  'fiscal_year_closes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    fiscalYearId: uuid('fiscal_year_id').notNull(),
    /** 1 for the first close of the year, + 1 for each close after a reopen. The finance.year.closed event uses this row's id. */
    revision: integer('revision').notNull().default(1),
    closedBy: uuid('closed_by').notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }).notNull().defaultNow(),
    reopenedAt: timestamp('reopened_at', { withTimezone: true }),
    reopenRequestId: uuid('reopen_request_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'fiscal_year_closes_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    unique('fiscal_year_closes_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'fiscal_year_closes_fiscal_year_fk',
      columns: [t.tenantId, t.organizationId, t.fiscalYearId],
      foreignColumns: [fiscalYears.tenantId, fiscalYears.organizationId, fiscalYears.id],
    }),
    foreignKey({
      name: 'fiscal_year_closes_closed_by_user_fk',
      columns: [t.tenantId, t.closedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'fiscal_year_closes_reopen_request_fk',
      columns: [t.tenantId, t.organizationId, t.reopenRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    unique('fiscal_year_closes_tenant_org_year_revision_unique').on(
      t.tenantId,
      t.organizationId,
      t.fiscalYearId,
      t.revision,
    ),
    check('fiscal_year_closes_revision_check', sql`${t.revision} >= 1`),
  ],
);
