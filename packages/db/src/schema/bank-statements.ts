// Finance schema file, filled by F18 (P7). Created empty by F00 so no later unit edits packages/db/src/index.ts.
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
  uuid,
} from 'drizzle-orm/pg-core';

import { companyBankAccounts } from './company-accounts.js';
import { documents } from './documents.js';
import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';

const money = (name: string) => numeric(name, { precision: 18, scale: 2 });

interface BankColumnMapShape {
  txnDate: number;
  valueDate?: number | undefined;
  description: number;
  reference?: number | undefined;
  debit?: number | undefined;
  credit?: number | undefined;
  amount?: number | undefined;
  balance?: number | undefined;
}

export const BANK_IMPORT_AMOUNT_STYLES = ['two_columns', 'signed'] as const;
export const BANK_STATEMENT_STATUSES = ['previewed', 'imported', 'discarded', 'expired'] as const;
export const BANK_STATEMENT_LINE_MATCH_STATES = ['unmatched', 'matched', 'excluded'] as const;

export const bankImportProfiles = appSchema.table(
  'bank_import_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    bankAccountId: uuid('bank_account_id').notNull(),
    columnMap: jsonb('column_map').$type<BankColumnMapShape>().notNull(),
    dateFormat: text('date_format').notNull(),
    amountStyle: text('amount_style', { enum: BANK_IMPORT_AMOUNT_STYLES }).notNull(),
    headerRows: integer('header_rows').notNull().default(1),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('bank_import_profiles_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'bank_import_profiles_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'bank_import_profiles_bank_account_fk',
      columns: [t.tenantId, t.organizationId, t.bankAccountId],
      foreignColumns: [
        companyBankAccounts.tenantId,
        companyBankAccounts.organizationId,
        companyBankAccounts.id,
      ],
    }),
    check(
      'bank_import_profiles_amount_style_check',
      sql`${t.amountStyle} in ('two_columns', 'signed')`,
    ),
    check('bank_import_profiles_version_check', sql`${t.version} >= 1`),
    unique('bank_import_profiles_tenant_org_account_unique').on(
      t.tenantId,
      t.organizationId,
      t.bankAccountId,
    ),
    check('bank_import_profiles_header_rows_check', sql`${t.headerRows} BETWEEN 0 AND 20`),
  ],
);

export const bankStatements = appSchema.table(
  'bank_statements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    bankAccountId: uuid('bank_account_id').notNull(),
    fromDate: date('from_date', { mode: 'string' }).notNull(),
    toDate: date('to_date', { mode: 'string' }).notNull(),
    openingBalance: money('opening_balance'),
    closingBalance: money('closing_balance'),
    documentId: uuid('document_id').notNull(),
    fileName: text('file_name').notNull(),
    status: text('status', { enum: BANK_STATEMENT_STATUSES }).notNull().default('previewed'),
    rowCount: integer('row_count').notNull().default(0),
    duplicateCount: integer('duplicate_count').notNull().default(0),
    rows: jsonb('rows')
      .$type<unknown[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdBy: uuid('created_by').notNull(),
    importedBy: uuid('imported_by'),
    importedAt: timestamp('imported_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('bank_statements_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'bank_statements_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'bank_statements_bank_account_fk',
      columns: [t.tenantId, t.organizationId, t.bankAccountId],
      foreignColumns: [
        companyBankAccounts.tenantId,
        companyBankAccounts.organizationId,
        companyBankAccounts.id,
      ],
    }),
    foreignKey({
      name: 'bank_statements_document_fk',
      columns: [t.tenantId, t.organizationId, t.documentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
    check(
      'bank_statements_status_check',
      sql`${t.status} in ('previewed', 'imported', 'discarded', 'expired')`,
    ),
    foreignKey({
      name: 'bank_statements_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'bank_statements_imported_by_user_fk',
      columns: [t.tenantId, t.importedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('bank_statements_dates_check', sql`${t.toDate} >= ${t.fromDate}`),
    check(
      'bank_statements_imported_check',
      sql`(${t.status} = 'imported') = (${t.importedAt} IS NOT NULL AND ${t.importedBy} IS NOT NULL)`,
    ),
    check('bank_statements_rows_check', sql`jsonb_typeof(${t.rows}) = 'array'`),
    check('bank_statements_version_check', sql`${t.version} >= 1`),
    index('bank_statements_tenant_org_account_idx').on(
      t.tenantId,
      t.organizationId,
      t.bankAccountId,
      t.toDate,
    ),
    index('bank_statements_previewed_created_idx')
      .on(t.createdAt)
      .where(sql`${t.status} = 'previewed'`),
  ],
);

export const bankStatementLines = appSchema.table(
  'bank_statement_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    statementId: uuid('statement_id').notNull(),
    bankAccountId: uuid('bank_account_id').notNull(),
    lineNo: integer('line_no').notNull(),
    txnDate: date('txn_date', { mode: 'string' }).notNull(),
    valueDate: date('value_date', { mode: 'string' }),
    description: text('description').notNull(),
    reference: text('reference'),
    debit: money('debit').notNull().default('0'),
    credit: money('credit').notNull().default('0'),
    balance: money('balance'),
    dedupeHash: text('dedupe_hash').notNull(),
    matchState: text('match_state', { enum: BANK_STATEMENT_LINE_MATCH_STATES })
      .notNull()
      .default('unmatched'),
    excludedReason: text('excluded_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('bank_statement_lines_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'bank_statement_lines_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'bank_statement_lines_statement_fk',
      columns: [t.tenantId, t.organizationId, t.statementId],
      foreignColumns: [bankStatements.tenantId, bankStatements.organizationId, bankStatements.id],
    }),
    foreignKey({
      name: 'bank_statement_lines_bank_account_fk',
      columns: [t.tenantId, t.organizationId, t.bankAccountId],
      foreignColumns: [
        companyBankAccounts.tenantId,
        companyBankAccounts.organizationId,
        companyBankAccounts.id,
      ],
    }),
    check(
      'bank_statement_lines_match_state_check',
      sql`${t.matchState} in ('unmatched', 'matched', 'excluded')`,
    ),
    unique('bank_statement_lines_tenant_org_account_hash_unique').on(
      t.tenantId,
      t.organizationId,
      t.bankAccountId,
      t.dedupeHash,
    ),
    unique('bank_statement_lines_tenant_org_statement_line_no_unique').on(
      t.tenantId,
      t.organizationId,
      t.statementId,
      t.lineNo,
    ),
    check(
      'bank_statement_lines_amounts_check',
      sql`${t.debit} >= 0 AND ${t.credit} >= 0 AND (${t.debit} = 0 OR ${t.credit} = 0)`,
    ),
    index('bank_statement_lines_tenant_org_account_date_idx').on(
      t.tenantId,
      t.organizationId,
      t.bankAccountId,
      t.txnDate,
    ),
  ],
);

export type BankImportProfileRow = typeof bankImportProfiles.$inferSelect;
export type BankStatementRow = typeof bankStatements.$inferSelect;
export type BankStatementLineRow = typeof bankStatementLines.$inferSelect;
