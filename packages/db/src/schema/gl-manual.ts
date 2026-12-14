// Finance schema file, filled by F10 (P7). Created empty by F00 so no later unit edits packages/db/src/index.ts.
// manual_journals and manual_journal_lines (0600): manual journals and their lines.
import { sql } from 'drizzle-orm';
import {
  bigint,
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
  uuid,
} from 'drizzle-orm/pg-core';

import { approvalRequests } from './approvals.js';
import { glAccounts } from './gl.js';
import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';

const money = (name: string) => numeric(name, { precision: 18, scale: 2 });

export const MANUAL_JOURNAL_KINDS = ['adjustment', 'accrual', 'reclass', 'opening'] as const;
export const MANUAL_JOURNAL_STATUSES = [
  'draft',
  'pending_approval',
  'posted',
  'rejected',
  'discarded',
  'reversed',
] as const;
export const MANUAL_JOURNAL_SIDES = ['debit', 'credit'] as const;

/** A manual journal of one entity. Numbered MJ-<FY>-<seq> at submit; posted through a posting event. */
export const manualJournals = appSchema.table(
  'manual_journals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    number: text('number'),
    seq: bigint('seq', { mode: 'number' }),
    fiscalYear: text('fiscal_year'),
    kind: text('kind', { enum: MANUAL_JOURNAL_KINDS }).notNull(),
    accountingDate: date('accounting_date', { mode: 'string' }).notNull(),
    memo: text('memo').notNull(),
    status: text('status', { enum: MANUAL_JOURNAL_STATUSES }).notNull().default('draft'),
    reversesManualJournalId: uuid('reverses_manual_journal_id'),
    autoReverseOn: date('auto_reverse_on', { mode: 'string' }),
    approvalRequestId: uuid('approval_request_id'),
    preparedBy: uuid('prepared_by').notNull(),
    totalNpr: money('total_npr'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('manual_journals_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('manual_journals_tenant_org_number_unique').on(t.tenantId, t.organizationId, t.number),
    unique('manual_journals_tenant_org_fy_seq_unique').on(
      t.tenantId,
      t.organizationId,
      t.fiscalYear,
      t.seq,
    ),
    unique('manual_journals_tenant_reverses_unique').on(t.tenantId, t.reversesManualJournalId),
    foreignKey({
      name: 'manual_journals_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'manual_journals_reverses_manual_journal_fk',
      columns: [t.tenantId, t.organizationId, t.reversesManualJournalId],
      foreignColumns: [t.tenantId, t.organizationId, t.id],
    }),
    foreignKey({
      name: 'manual_journals_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.approvalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    foreignKey({
      name: 'manual_journals_prepared_by_user_fk',
      columns: [t.tenantId, t.preparedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('manual_journals_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
    check(
      'manual_journals_kind_check',
      sql`${t.kind} in ('adjustment', 'accrual', 'reclass', 'opening')`,
    ),
    check(
      'manual_journals_status_check',
      sql`${t.status} in ('draft', 'pending_approval', 'posted', 'rejected', 'discarded', 'reversed')`,
    ),
    check('manual_journals_version_check', sql`${t.version} >= 1`),
    check('manual_journals_memo_check', sql`btrim(${t.memo}) <> ''`),
    check(
      'manual_journals_number_complete_check',
      sql`(${t.number} IS NULL) = (${t.seq} IS NULL) AND (${t.number} IS NULL) = (${t.fiscalYear} IS NULL)`,
    ),
    check(
      'manual_journals_number_format_check',
      sql`${t.number} IS NULL OR (${t.number} LIKE 'MJ-%' AND ${t.seq} >= 1)`,
    ),
    check(
      'manual_journals_number_status_check',
      sql`${t.status} in ('draft', 'discarded') OR ${t.number} IS NOT NULL`,
    ),
    check(
      'manual_journals_posted_check',
      sql`(${t.status} in ('posted', 'reversed')) = (${t.postedAt} IS NOT NULL)`,
    ),
  ],
);

/** One line of a manual journal. Replaced as a whole on each save of the draft. */
export const manualJournalLines = appSchema.table(
  'manual_journal_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    manualJournalId: uuid('manual_journal_id').notNull(),
    lineNo: integer('line_no').notNull(),
    glAccountId: uuid('gl_account_id').notNull(),
    side: text('side', { enum: MANUAL_JOURNAL_SIDES }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    amount: money('amount').notNull(),
    fxRate: numeric('fx_rate', { precision: 18, scale: 6 }).notNull(),
    amountNpr: money('amount_npr').notNull(),
    customerPartyId: uuid('customer_party_id'),
    customerPartyKind: text('customer_party_kind').generatedAlwaysAs(sql`'customer'`),
    vendorPartyId: uuid('vendor_party_id'),
    vendorPartyKind: text('vendor_party_kind').generatedAlwaysAs(sql`'vendor'`),
    projectId: uuid('project_id'),
    costCenterId: uuid('cost_center_id'),
    departmentId: uuid('department_id'),
    memo: text('memo'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('manual_journal_lines_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('manual_journal_lines_tenant_org_journal_line_no_unique').on(
      t.tenantId,
      t.organizationId,
      t.manualJournalId,
      t.lineNo,
    ),
    foreignKey({
      name: 'manual_journal_lines_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'manual_journal_lines_manual_journal_fk',
      columns: [t.tenantId, t.organizationId, t.manualJournalId],
      foreignColumns: [
        manualJournals.tenantId,
        manualJournals.organizationId,
        manualJournals.id,
      ],
    }),
    foreignKey({
      name: 'manual_journal_lines_gl_account_fk',
      columns: [t.tenantId, t.organizationId, t.glAccountId],
      foreignColumns: [
        glAccounts.tenantId,
        glAccounts.organizationId,
        glAccounts.id,
      ],
    }),
    index('manual_journal_lines_tenant_customer_party_idx').on(t.tenantId, t.customerPartyId),
    index('manual_journal_lines_tenant_vendor_party_idx').on(t.tenantId, t.vendorPartyId),
    check('manual_journal_lines_side_check', sql`${t.side} in ('debit', 'credit')`),
    check('manual_journal_lines_amount_check', sql`${t.amount} > 0 AND ${t.amountNpr} > 0`),
    check('manual_journal_lines_fx_rate_check', sql`${t.fxRate} > 0`),
    check('manual_journal_lines_currency_check', sql`${t.currency} in ('NPR', 'INR', 'USD')`),
    check('manual_journal_lines_line_no_check', sql`${t.lineNo} >= 1`),
  ],
);

export type ManualJournalRow = typeof manualJournals.$inferSelect;
export type ManualJournalLineRow = typeof manualJournalLines.$inferSelect;
