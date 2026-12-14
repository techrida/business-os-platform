// Finance schema file, filled by F17 (P7). Created empty by F00 so no later unit edits packages/db/src/index.ts.
// Not modelled here: the guard triggers (cash_accounts_guard, bank_entries_guard, cheques_guard), the tenant rule and
// REVOKE DELETE (0585_bank_and_cash.sql). journal_lines_cash_account_fk, payments_deposit_cash_account_fk and the two
// payouts keys to these tables live in SQL only (0586), so payments.ts and payouts.ts do not import this file.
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
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { COMPANY_ACCOUNT_STATUSES, companyBankAccounts } from './company-accounts.js';
import { users } from './identity.js';
import { payments } from './payments.js';
import { payouts } from './payouts.js';
import { appSchema, organizations, tenants } from './platform.js';

export const BANK_ENTRY_KINDS = [
  'transfer',
  'bank_charge',
  'interest',
  'cash_deposit',
  'cash_withdrawal',
] as const;
export const BANK_ENTRY_STATUSES = ['recorded', 'confirmed', 'reversed'] as const;
export const CHEQUE_DIRECTIONS = ['issued', 'received'] as const;
export const CHEQUE_STATUSES = ['open', 'cleared', 'bounced', 'cancelled', 'stale'] as const;
const BANK_CURRENCIES = ['NPR', 'INR', 'USD'] as const;

const money = (name: string) => numeric(name, { precision: 18, scale: 2 });

/** Petty cash boxes and other cash the entity holds (0585). Retired, never deleted; the currency is fixed. */
export const cashAccounts = appSchema.table(
  'cash_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    name: text('name').notNull(),
    currency: char('currency', { length: 3, enum: BANK_CURRENCIES }).notNull(),
    custodianUserId: uuid('custodian_user_id'),
    status: text('status', { enum: COMPANY_ACCOUNT_STATUSES }).notNull().default('active'),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('cash_accounts_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    uniqueIndex('cash_accounts_tenant_org_name_unique').on(
      t.tenantId,
      t.organizationId,
      sql`lower(${t.name})`,
    ),
    foreignKey({
      name: 'cash_accounts_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'cash_accounts_custodian_user_id_user_fk',
      columns: [t.tenantId, t.custodianUserId],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('cash_accounts_status_check', sql`${t.status} in ('active', 'retired')`),
    check('cash_accounts_name_check', sql`btrim(${t.name}) <> ''`),
    check('cash_accounts_currency_check', sql`${t.currency} in ('NPR', 'INR', 'USD')`),
    check(
      'cash_accounts_retired_at_check',
      sql`(${t.status} = 'retired') = (${t.retiredAt} IS NOT NULL)`,
    ),
    check('cash_accounts_version_check', sql`${t.version} >= 1`),
  ],
);

/** Money movements with no business document (0585). Numbered BE-{FY}-{seq:05} and posted at confirm. */
export const bankEntries = appSchema.table(
  'bank_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    number: text('number'),
    seq: bigint('seq', { mode: 'number' }),
    fiscalYear: text('fiscal_year'),
    kind: text('kind', { enum: BANK_ENTRY_KINDS }).notNull(),
    fromBankAccountId: uuid('from_bank_account_id'),
    fromCashAccountId: uuid('from_cash_account_id'),
    toBankAccountId: uuid('to_bank_account_id'),
    toCashAccountId: uuid('to_cash_account_id'),
    amount: money('amount').notNull(),
    currency: char('currency', { length: 3, enum: BANK_CURRENCIES }).notNull(),
    entryDate: date('entry_date', { mode: 'string' }).notNull(),
    reference: text('reference'),
    memo: text('memo'),
    status: text('status', { enum: BANK_ENTRY_STATUSES }).notNull().default('recorded'),
    recordedBy: uuid('recorded_by').notNull(),
    confirmedBy: uuid('confirmed_by'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    soleEligibleReason: text('sole_eligible_reason'),
    reversalReason: text('reversal_reason'),
    fxRate: numeric('fx_rate', { precision: 18, scale: 6 }),
    fxSource: text('fx_source'),
    fxDate: date('fx_date', { mode: 'string' }),
    amountNpr: money('amount_npr'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('bank_entries_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('bank_entries_tenant_org_number_unique').on(t.tenantId, t.organizationId, t.number),
    unique('bank_entries_tenant_org_fy_seq_unique').on(
      t.tenantId,
      t.organizationId,
      t.fiscalYear,
      t.seq,
    ),
    foreignKey({
      name: 'bank_entries_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'bank_entries_from_bank_account_fk',
      columns: [t.tenantId, t.organizationId, t.fromBankAccountId],
      foreignColumns: [
        companyBankAccounts.tenantId,
        companyBankAccounts.organizationId,
        companyBankAccounts.id,
      ],
    }),
    foreignKey({
      name: 'bank_entries_from_cash_account_fk',
      columns: [t.tenantId, t.organizationId, t.fromCashAccountId],
      foreignColumns: [cashAccounts.tenantId, cashAccounts.organizationId, cashAccounts.id],
    }),
    foreignKey({
      name: 'bank_entries_to_bank_account_fk',
      columns: [t.tenantId, t.organizationId, t.toBankAccountId],
      foreignColumns: [
        companyBankAccounts.tenantId,
        companyBankAccounts.organizationId,
        companyBankAccounts.id,
      ],
    }),
    foreignKey({
      name: 'bank_entries_to_cash_account_fk',
      columns: [t.tenantId, t.organizationId, t.toCashAccountId],
      foreignColumns: [cashAccounts.tenantId, cashAccounts.organizationId, cashAccounts.id],
    }),
    foreignKey({
      name: 'bank_entries_recorded_by_user_fk',
      columns: [t.tenantId, t.recordedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'bank_entries_confirmed_by_user_fk',
      columns: [t.tenantId, t.confirmedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('bank_entries_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
    index('bank_entries_tenant_org_date_idx').on(t.tenantId, t.organizationId, t.entryDate),
    check(
      'bank_entries_kind_check',
      sql`${t.kind} in ('transfer', 'bank_charge', 'interest', 'cash_deposit', 'cash_withdrawal')`,
    ),
    check('bank_entries_status_check', sql`${t.status} in ('recorded', 'confirmed', 'reversed')`),
    check('bank_entries_version_check', sql`${t.version} >= 1`),
    check('bank_entries_amount_check', sql`${t.amount} > 0`),
    check('bank_entries_currency_check', sql`${t.currency} in ('NPR', 'INR', 'USD')`),
    check(
      'bank_entries_accounts_check',
      sql`num_nonnulls(${t.fromBankAccountId}, ${t.fromCashAccountId}) <= 1 AND num_nonnulls(${t.toBankAccountId}, ${t.toCashAccountId}) <= 1 AND (${t.kind} <> 'transfer' OR (${t.fromBankAccountId} IS NOT NULL AND ${t.toBankAccountId} IS NOT NULL)) AND (${t.kind} <> 'bank_charge' OR ${t.fromBankAccountId} IS NOT NULL) AND (${t.kind} <> 'interest' OR ${t.toBankAccountId} IS NOT NULL) AND (${t.kind} <> 'cash_deposit' OR (${t.fromCashAccountId} IS NOT NULL AND ${t.toBankAccountId} IS NOT NULL)) AND (${t.kind} <> 'cash_withdrawal' OR (${t.fromBankAccountId} IS NOT NULL AND ${t.toCashAccountId} IS NOT NULL))`,
    ),
    check(
      'bank_entries_confirmer_check',
      sql`${t.confirmedBy} IS NULL OR ${t.confirmedBy} <> ${t.recordedBy} OR ${t.soleEligibleReason} IS NOT NULL`,
    ),
    check(
      'bank_entries_number_complete_check',
      sql`(${t.number} IS NULL) = (${t.seq} IS NULL) AND (${t.number} IS NULL) = (${t.fiscalYear} IS NULL)`,
    ),
    check(
      'bank_entries_number_status_check',
      sql`(${t.status} IN ('confirmed', 'reversed')) = (${t.number} IS NOT NULL)`,
    ),
    check(
      'bank_entries_number_format_check',
      sql`${t.number} IS NULL OR (${t.number} LIKE 'BE-%' AND ${t.seq} >= 1)`,
    ),
    check(
      'bank_entries_reversal_check',
      sql`${t.status} <> 'reversed' OR (${t.reversalReason} IS NOT NULL AND btrim(${t.reversalReason}) <> '')`,
    ),
  ],
);

/** Cheques written (issued) or received (0585). Unique per account, direction and number. */
export const cheques = appSchema.table(
  'cheques',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    direction: text('direction', { enum: CHEQUE_DIRECTIONS }).notNull(),
    bankAccountId: uuid('bank_account_id').notNull(),
    chequeNo: text('cheque_no').notNull(),
    chequeDate: date('cheque_date', { mode: 'string' }).notNull(),
    amount: money('amount').notNull(),
    currency: char('currency', { length: 3, enum: BANK_CURRENCIES }).notNull(),
    partyName: text('party_name').notNull(),
    payoutId: uuid('payout_id'),
    paymentId: uuid('payment_id'),
    status: text('status', { enum: CHEQUE_STATUSES }).notNull().default('open'),
    clearedOn: date('cleared_on', { mode: 'string' }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('cheques_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('cheques_tenant_org_account_direction_no_unique').on(
      t.tenantId,
      t.organizationId,
      t.bankAccountId,
      t.direction,
      t.chequeNo,
    ),
    foreignKey({
      name: 'cheques_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'cheques_bank_account_fk',
      columns: [t.tenantId, t.organizationId, t.bankAccountId],
      foreignColumns: [
        companyBankAccounts.tenantId,
        companyBankAccounts.organizationId,
        companyBankAccounts.id,
      ],
    }),
    foreignKey({
      name: 'cheques_payout_fk',
      columns: [t.tenantId, t.organizationId, t.payoutId],
      foreignColumns: [payouts.tenantId, payouts.organizationId, payouts.id],
    }),
    foreignKey({
      name: 'cheques_payment_fk',
      columns: [t.tenantId, t.organizationId, t.paymentId],
      foreignColumns: [payments.tenantId, payments.organizationId, payments.id],
    }),
    index('cheques_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
    check('cheques_direction_check', sql`${t.direction} in ('issued', 'received')`),
    check(
      'cheques_status_check',
      sql`${t.status} in ('open', 'cleared', 'bounced', 'cancelled', 'stale')`,
    ),
    check('cheques_version_check', sql`${t.version} >= 1`),
    check('cheques_amount_check', sql`${t.amount} > 0`),
    check('cheques_currency_check', sql`${t.currency} in ('NPR', 'INR', 'USD')`),
    check(
      'cheques_link_check',
      sql`(${t.payoutId} IS NULL OR ${t.direction} = 'issued') AND (${t.paymentId} IS NULL OR ${t.direction} = 'received')`,
    ),
    check('cheques_cleared_check', sql`(${t.status} = 'cleared') = (${t.clearedOn} IS NOT NULL)`),
  ],
);

export type CashAccountRow = typeof cashAccounts.$inferSelect;
export type BankEntryRow = typeof bankEntries.$inferSelect;
export type ChequeRow = typeof cheques.$inferSelect;
