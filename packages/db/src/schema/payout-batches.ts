// Finance schema file, filled by F14 (P7). Created empty by F00 so no later unit edits packages/db/src/index.ts.
// Not modelled here: the payout_batches_guard trigger and REVOKE DELETE (0560_payout_batches.sql).
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
  check,
  foreignKey,
  index,
  integer,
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

export const PAYOUT_BATCH_STATUSES = ['draft', 'exported', 'confirmed', 'cancelled'] as const;
const PAYOUT_BATCH_CURRENCIES = ['NPR', 'INR', 'USD'] as const;

export const payoutBatches = appSchema.table(
  'payout_batches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    number: text('number').notNull(),
    seq: bigint('seq', { mode: 'number' }).notNull(),
    fiscalYear: text('fiscal_year').notNull(),
    fromBankAccountId: uuid('from_bank_account_id').notNull(),
    currency: char('currency', { length: 3, enum: PAYOUT_BATCH_CURRENCIES }).notNull(),
    status: text('status', { enum: PAYOUT_BATCH_STATUSES }).notNull().default('draft'),
    containsSalary: boolean('contains_salary').notNull().default(false),
    exportDocumentId: uuid('export_document_id'),
    exportedAt: timestamp('exported_at', { withTimezone: true }),
    exportedBy: uuid('exported_by'),
    exportCount: integer('export_count').notNull().default(0),
    totalAmount: numeric('total_amount', { precision: 18, scale: 2 }).notNull().default('0'),
    confirmedBy: uuid('confirmed_by'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('payout_batches_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('payout_batches_tenant_org_number_unique').on(t.tenantId, t.organizationId, t.number),
    unique('payout_batches_tenant_org_fy_seq_unique').on(
      t.tenantId,
      t.organizationId,
      t.fiscalYear,
      t.seq,
    ),
    foreignKey({
      name: 'payout_batches_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'payout_batches_from_bank_account_fk',
      columns: [t.tenantId, t.organizationId, t.fromBankAccountId],
      foreignColumns: [
        companyBankAccounts.tenantId,
        companyBankAccounts.organizationId,
        companyBankAccounts.id,
      ],
    }),
    foreignKey({
      name: 'payout_batches_export_document_fk',
      columns: [t.tenantId, t.organizationId, t.exportDocumentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
    foreignKey({
      name: 'payout_batches_exported_by_user_fk',
      columns: [t.tenantId, t.exportedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'payout_batches_confirmed_by_user_fk',
      columns: [t.tenantId, t.confirmedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'payout_batches_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('payout_batches_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
    check(
      'payout_batches_status_check',
      sql`${t.status} in ('draft', 'exported', 'confirmed', 'cancelled')`,
    ),
    check('payout_batches_version_check', sql`${t.version} >= 1`),
    check('payout_batches_number_format_check', sql`${t.number} LIKE 'PB-%' AND ${t.seq} >= 1`),
    check('payout_batches_currency_check', sql`${t.currency} in ('NPR', 'INR', 'USD')`),
    check(
      'payout_batches_confirmed_check',
      sql`(${t.status} = 'confirmed') = (${t.confirmedAt} IS NOT NULL AND ${t.confirmedBy} IS NOT NULL)`,
    ),
  ],
);

export type PayoutBatchRow = typeof payoutBatches.$inferSelect;
