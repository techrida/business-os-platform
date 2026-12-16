// Finance schema file, filled by F19 (P7). Created empty by F00 so no later unit edits packages/db/src/index.ts.
// bank_reconciliations, bank_match_groups, bank_match_items (0635, P7 unit F19).
import { sql } from 'drizzle-orm';
import {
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
import { bankStatementLines } from './bank-statements.js';
import { companyBankAccounts } from './company-accounts.js';
import { journalLines } from './gl.js';
import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';

export const BANK_RECONCILIATION_STATUSES = [
  'in_progress',
  'pending_approval',
  'approved',
] as const;
export const BANK_MATCH_GROUP_STATUSES = ['matched', 'unmatched'] as const;

const money = (name: string) => numeric(name, { precision: 18, scale: 2 });

/** One reconciliation of one company bank account on one date. One open (not approved) per account. */
export const bankReconciliations = appSchema.table(
  'bank_reconciliations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    bankAccountId: uuid('bank_account_id').notNull(),
    asOfDate: date('as_of_date', { mode: 'string' }).notNull(),
    statementBalance: money('statement_balance').notNull(),
    bookBalance: money('book_balance').notNull(),
    status: text('status', { enum: BANK_RECONCILIATION_STATUSES }).notNull().default('in_progress'),
    preparedBy: uuid('prepared_by').notNull(),
    approvalRequestId: uuid('approval_request_id'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    reopenReason: text('reopen_reason'),
    /** Frozen at approval: balances, matched groups, unmatched timing items (`BankReconciliationSnapshot`). */
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('bank_reconciliations_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'bank_reconciliations_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'bank_reconciliations_bank_account_fk',
      columns: [t.tenantId, t.organizationId, t.bankAccountId],
      foreignColumns: [
        companyBankAccounts.tenantId,
        companyBankAccounts.organizationId,
        companyBankAccounts.id,
      ],
    }),
    foreignKey({
      name: 'bank_reconciliations_prepared_by_user_fk',
      columns: [t.tenantId, t.preparedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'bank_reconciliations_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.approvalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    uniqueIndex('bank_reconciliations_tenant_org_account_open_unique')
      .on(t.tenantId, t.organizationId, t.bankAccountId)
      .where(sql`${t.status} <> 'approved'`),
    index('bank_reconciliations_tenant_org_account_date_idx').on(
      t.tenantId,
      t.organizationId,
      t.bankAccountId,
      t.asOfDate,
    ),
    check(
      'bank_reconciliations_status_check',
      sql`${t.status} in ('in_progress', 'pending_approval', 'approved')`,
    ),
    check('bank_reconciliations_version_check', sql`${t.version} >= 1`),
    check(
      'bank_reconciliations_approved_check',
      sql`(${t.status} = 'approved') = (${t.approvedAt} IS NOT NULL) AND (${t.status} = 'approved') = (${t.snapshot} IS NOT NULL)`,
    ),
  ],
);

/** Statement lines and journal lines matched together. `unmatched` = the group was undone; the row is kept. */
export const bankMatchGroups = appSchema.table(
  'bank_match_groups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    reconciliationId: uuid('reconciliation_id').notNull(),
    status: text('status', { enum: BANK_MATCH_GROUP_STATUSES }).notNull().default('matched'),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('bank_match_groups_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'bank_match_groups_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'bank_match_groups_reconciliation_fk',
      columns: [t.tenantId, t.organizationId, t.reconciliationId],
      foreignColumns: [
        bankReconciliations.tenantId,
        bankReconciliations.organizationId,
        bankReconciliations.id,
      ],
    }),
    foreignKey({
      name: 'bank_match_groups_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('bank_match_groups_tenant_org_reconciliation_idx').on(
      t.tenantId,
      t.organizationId,
      t.reconciliationId,
    ),
    check('bank_match_groups_status_check', sql`${t.status} in ('matched', 'unmatched')`),
  ],
);

/** One side of a match: exactly one of a statement line and a journal line. */
export const bankMatchItems = appSchema.table(
  'bank_match_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    groupId: uuid('group_id').notNull(),
    statementLineId: uuid('statement_line_id'),
    journalLineId: uuid('journal_line_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('bank_match_items_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'bank_match_items_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'bank_match_items_group_fk',
      columns: [t.tenantId, t.organizationId, t.groupId],
      foreignColumns: [
        bankMatchGroups.tenantId,
        bankMatchGroups.organizationId,
        bankMatchGroups.id,
      ],
    }),
    foreignKey({
      name: 'bank_match_items_statement_line_fk',
      columns: [t.tenantId, t.organizationId, t.statementLineId],
      foreignColumns: [
        bankStatementLines.tenantId,
        bankStatementLines.organizationId,
        bankStatementLines.id,
      ],
    }),
    foreignKey({
      name: 'bank_match_items_journal_line_fk',
      columns: [t.tenantId, t.organizationId, t.journalLineId],
      foreignColumns: [journalLines.tenantId, journalLines.organizationId, journalLines.id],
    }),
    index('bank_match_items_tenant_org_group_idx').on(t.tenantId, t.organizationId, t.groupId),
    index('bank_match_items_tenant_org_statement_line_idx').on(
      t.tenantId,
      t.organizationId,
      t.statementLineId,
    ),
    index('bank_match_items_tenant_org_journal_line_idx').on(
      t.tenantId,
      t.organizationId,
      t.journalLineId,
    ),
    check(
      'bank_match_items_side_check',
      sql`num_nonnulls(${t.statementLineId}, ${t.journalLineId}) = 1`,
    ),
  ],
);
