// Finance schema file, filled by F21 (P7). Created empty by F00 so no later unit edits packages/db/src/index.ts.
// tax_returns and tax_payments (0615, P7 unit F21). payouts.ts does not import this file (it would make an import
// cycle): payout_lines_tax_payment_fk is declared in SQL only.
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

import { documents } from './documents.js';
import { fiscalPeriods } from './gl-periods.js';
import { users } from './identity.js';
import { payouts } from './payouts.js';
import { appSchema, organizations, tenants } from './platform.js';

export const TAX_RETURN_KINDS = ['vat'] as const;
export const TAX_RETURN_STATUSES = ['draft', 'prepared', 'filed', 'amended'] as const;
export const TAX_PAYMENT_KINDS = ['vat', 'tds'] as const;

const money = (name: string) => numeric(name, { precision: 18, scale: 2 });

/** One revision of a tax return for one VAT month. `amended` = a later revision replaced this filed one. */
export const taxReturns = appSchema.table(
  'tax_returns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    kind: text('kind', { enum: TAX_RETURN_KINDS }).notNull(),
    fiscalPeriodId: uuid('fiscal_period_id').notNull(),
    revision: integer('revision').notNull().default(1),
    status: text('status', { enum: TAX_RETURN_STATUSES }).notNull().default('draft'),
    /** `VatReturnFigures` (names/finance/api.md 5.13), every value a 2-decimal NPR string. */
    figures: jsonb('figures')
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    preparedBy: uuid('prepared_by'),
    preparedAt: timestamp('prepared_at', { withTimezone: true }),
    filedOn: date('filed_on', { mode: 'string' }),
    filedBy: uuid('filed_by'),
    filingReference: text('filing_reference'),
    proofDocumentId: uuid('proof_document_id'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('tax_returns_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('tax_returns_tenant_org_kind_period_revision_unique').on(
      t.tenantId,
      t.organizationId,
      t.kind,
      t.fiscalPeriodId,
      t.revision,
    ),
    foreignKey({
      name: 'tax_returns_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'tax_returns_fiscal_period_fk',
      columns: [t.tenantId, t.organizationId, t.fiscalPeriodId],
      foreignColumns: [fiscalPeriods.tenantId, fiscalPeriods.organizationId, fiscalPeriods.id],
    }),
    foreignKey({
      name: 'tax_returns_prepared_by_user_fk',
      columns: [t.tenantId, t.preparedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'tax_returns_filed_by_user_fk',
      columns: [t.tenantId, t.filedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'tax_returns_proof_document_fk',
      columns: [t.tenantId, t.organizationId, t.proofDocumentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
    check('tax_returns_kind_check', sql`${t.kind} in ('vat')`),
    check(
      'tax_returns_status_check',
      sql`${t.status} in ('draft', 'prepared', 'filed', 'amended')`,
    ),
    check('tax_returns_version_check', sql`${t.version} >= 1`),
    check('tax_returns_revision_check', sql`${t.revision} >= 1`),
    check(
      'tax_returns_filed_check',
      sql`${t.status} NOT IN ('filed', 'amended') OR (${t.filedOn} IS NOT NULL AND ${t.filedBy} IS NOT NULL AND ${t.filingReference} IS NOT NULL)`,
    ),
  ],
);

/** One tax amount paid for one VAT month, by one `tax_authority` payout. Append-only (trigger). */
export const taxPayments = appSchema.table(
  'tax_payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    kind: text('kind', { enum: TAX_PAYMENT_KINDS }).notNull(),
    fiscalPeriodId: uuid('fiscal_period_id').notNull(),
    amount: money('amount').notNull(),
    payoutId: uuid('payout_id').notNull(),
    voucherReference: text('voucher_reference'),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('tax_payments_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'tax_payments_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'tax_payments_fiscal_period_fk',
      columns: [t.tenantId, t.organizationId, t.fiscalPeriodId],
      foreignColumns: [fiscalPeriods.tenantId, fiscalPeriods.organizationId, fiscalPeriods.id],
    }),
    foreignKey({
      name: 'tax_payments_payout_fk',
      columns: [t.tenantId, t.organizationId, t.payoutId],
      foreignColumns: [payouts.tenantId, payouts.organizationId, payouts.id],
    }),
    foreignKey({
      name: 'tax_payments_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('tax_payments_tenant_org_payout_idx').on(t.tenantId, t.organizationId, t.payoutId),
    index('tax_payments_tenant_org_period_idx').on(
      t.tenantId,
      t.organizationId,
      t.fiscalPeriodId,
      t.kind,
    ),
    check('tax_payments_kind_check', sql`${t.kind} in ('vat', 'tds')`),
    check('tax_payments_amount_check', sql`${t.amount} > 0`),
  ],
);

export type TaxReturnRow = typeof taxReturns.$inferSelect;
export type TaxPaymentRow = typeof taxPayments.$inferSelect;
