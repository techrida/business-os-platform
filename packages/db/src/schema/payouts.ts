// Finance schema file, filled by F11 (P7). Created empty by F00 so no later unit edits packages/db/src/index.ts.
// Drizzle tables for migration 0525_payouts: payments the company made (payouts), their lines against payment
// request lines, and their proof files. Money is numeric(18,2) and FX rates numeric(18,6), read as strings.
// Not modelled here: the payouts_guard, payout_lines_guard and payout_lines_sum triggers, the append-only trigger of
// payout_proofs, and the privileges (bos_app has no DELETE on payouts and no UPDATE or DELETE on payout_proofs).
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

import { companyBankAccounts } from './company-accounts.js';
import { documents } from './documents.js';
import { expensePaymentHandoffs } from './expenses-handoffs.js';
import { users } from './identity.js';
import { openItems } from './ledger.js';
import { paymentRequestLines, paymentRequests } from './payables.js';
import { payoutBatches } from './payout-batches.js';
import { employees } from './people.js';
import { payrollRuns, payslips } from './payroll-runs.js';
import { appSchema, organizations, tenants } from './platform.js';
import { vendorAccounts } from './vendors.js';

export const PAYOUT_PAYEE_KINDS = ['vendor', 'employee', 'tax_authority'] as const;
export const PAYOUT_METHODS = ['bank_transfer', 'qr', 'wire', 'cheque', 'cash'] as const;
export const PAYOUT_STATUSES = [
  'recorded',
  'confirmed',
  'rejected',
  'withdrawn',
  'reversed',
] as const;
export const PAYOUT_LINE_SOURCE_KINDS = [
  'payment_request_line',
  'open_item',
  'advance',
  'people_handoff',
  'tax_liability',
  'payslip',
] as const;
export const PAYOUT_DIRECTIONS = ['pay', 'collect'] as const;
export type PayoutDirection = (typeof PAYOUT_DIRECTIONS)[number];
const PAYOUT_CURRENCIES = ['NPR', 'INR', 'USD'] as const;

const money = (name: string) => numeric(name, { precision: 18, scale: 2 });

export const payouts = appSchema.table(
  'payouts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    number: text('number'),
    seq: bigint('seq', { mode: 'number' }),
    fiscalYear: text('fiscal_year'),
    payeeKind: text('payee_kind', { enum: PAYOUT_PAYEE_KINDS }).notNull(),
    vendorId: uuid('vendor_id'),
    employeeId: uuid('employee_id'),
    payrollRunId: uuid('payroll_run_id'),
    paymentRequestId: uuid('payment_request_id'),
    direction: text('direction', { enum: PAYOUT_DIRECTIONS }).notNull().default('pay'),
    method: text('method', { enum: PAYOUT_METHODS }).notNull(),
    fromBankAccountId: uuid('from_bank_account_id'),
    /** 0586 (F17); payouts_from_cash_account_fk and payouts_cheque_fk are SQL only (bank.ts imports this file). */
    fromCashAccountId: uuid('from_cash_account_id'),
    payeeBankLast4: text('payee_bank_last4'),
    currency: char('currency', { length: 3, enum: PAYOUT_CURRENCIES }).notNull(),
    amount: money('amount').notNull(),
    paidOn: date('paid_on', { mode: 'string' }).notNull(),
    bankReference: text('bank_reference'),
    chequeId: uuid('cheque_id'),
    status: text('status', { enum: PAYOUT_STATUSES }).notNull().default('recorded'),
    recordedBy: uuid('recorded_by').notNull(),
    confirmedBy: uuid('confirmed_by'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    soleEligibleReason: text('sole_eligible_reason'),
    rejectionReason: text('rejection_reason'),
    reversalReason: text('reversal_reason'),
    reversedBy: uuid('reversed_by'),
    reversedAt: timestamp('reversed_at', { withTimezone: true }),
    fxRate: numeric('fx_rate', { precision: 18, scale: 6 }),
    fxSource: text('fx_source'),
    fxDate: date('fx_date', { mode: 'string' }),
    amountNpr: money('amount_npr'),
    batchId: uuid('batch_id'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('payouts_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('payouts_tenant_org_number_unique').on(t.tenantId, t.organizationId, t.number),
    unique('payouts_tenant_org_fy_seq_unique').on(
      t.tenantId,
      t.organizationId,
      t.fiscalYear,
      t.seq,
    ),
    foreignKey({
      name: 'payouts_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'payouts_vendor_account_fk',
      columns: [t.tenantId, t.organizationId, t.vendorId],
      foreignColumns: [
        vendorAccounts.tenantId,
        vendorAccounts.organizationId,
        vendorAccounts.vendorId,
      ],
    }),
    foreignKey({
      name: 'payouts_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'payouts_payroll_run_fk',
      columns: [t.tenantId, t.organizationId, t.payrollRunId],
      foreignColumns: [payrollRuns.tenantId, payrollRuns.organizationId, payrollRuns.id],
    }),
    foreignKey({
      name: 'payouts_payment_request_fk',
      columns: [t.tenantId, t.organizationId, t.paymentRequestId],
      foreignColumns: [
        paymentRequests.tenantId,
        paymentRequests.organizationId,
        paymentRequests.id,
      ],
    }),
    foreignKey({
      name: 'payouts_from_bank_account_fk',
      columns: [t.tenantId, t.organizationId, t.fromBankAccountId],
      foreignColumns: [
        companyBankAccounts.tenantId,
        companyBankAccounts.organizationId,
        companyBankAccounts.id,
      ],
    }),
    foreignKey({
      name: 'payouts_recorded_by_user_fk',
      columns: [t.tenantId, t.recordedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'payouts_confirmed_by_user_fk',
      columns: [t.tenantId, t.confirmedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'payouts_reversed_by_user_fk',
      columns: [t.tenantId, t.reversedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'payouts_batch_fk',
      columns: [t.tenantId, t.organizationId, t.batchId],
      foreignColumns: [payoutBatches.tenantId, payoutBatches.organizationId, payoutBatches.id],
    }),
    index('payouts_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
    index('payouts_tenant_org_payment_request_idx').on(
      t.tenantId,
      t.organizationId,
      t.paymentRequestId,
    ),
    index('payouts_tenant_org_vendor_idx').on(t.tenantId, t.organizationId, t.vendorId),
    index('payouts_tenant_org_employee_idx').on(t.tenantId, t.organizationId, t.employeeId),
    index('payouts_tenant_org_payroll_run_idx').on(
      t.tenantId,
      t.organizationId,
      t.payrollRunId,
    ),
    index('payouts_tenant_org_batch_idx').on(t.tenantId, t.organizationId, t.batchId),
    check(
      'payouts_payee_kind_check',
      sql`${t.payeeKind} in ('vendor', 'employee', 'tax_authority')`,
    ),
    check(
      'payouts_method_check',
      sql`${t.method} in ('bank_transfer', 'qr', 'wire', 'cheque', 'cash')`,
    ),
    check(
      'payouts_status_check',
      sql`${t.status} in ('recorded', 'confirmed', 'rejected', 'withdrawn', 'reversed')`,
    ),
    check('payouts_currency_check', sql`${t.currency} in ('NPR', 'INR', 'USD')`),
    check('payouts_amount_check', sql`${t.amount} > 0`),
    check('payouts_version_check', sql`${t.version} >= 1`),
    check(
      'payouts_payroll_run_check',
      sql`${t.payrollRunId} IS NULL OR (${t.payeeKind} = 'employee' AND ${t.direction} = 'pay')`,
    ),
    check(
      'payouts_payee_check',
      sql`(${t.payeeKind} = 'vendor') = (${t.vendorId} IS NOT NULL) AND (${t.payeeKind} = 'employee') = (${t.employeeId} IS NOT NULL) AND (${t.payeeKind} <> 'vendor' OR ${t.paymentRequestId} IS NOT NULL)`,
    ),
    check(
      'payouts_direction_check',
      sql`${t.direction} in ('pay', 'collect') AND (${t.direction} = 'pay' OR ${t.payeeKind} = 'employee')`,
    ),
    check(
      'payouts_from_account_check',
      sql`num_nonnulls(${t.fromBankAccountId}, ${t.fromCashAccountId}) = 1`,
    ),
    check(
      'payouts_payee_bank_last4_check',
      sql`${t.payeeBankLast4} IS NULL OR ${t.payeeBankLast4} ~ '^[A-Za-z0-9]{4}$'`,
    ),
    check(
      'payouts_bank_reference_check',
      sql`${t.bankReference} IS NULL OR btrim(${t.bankReference}) <> ''`,
    ),
    check(
      'payouts_confirmer_check',
      sql`${t.confirmedBy} IS NULL OR ${t.confirmedBy} <> ${t.recordedBy} OR ${t.soleEligibleReason} IS NOT NULL`,
    ),
    check(
      'payouts_confirmation_status_check',
      sql`(${t.status} IN ('confirmed', 'reversed')) = (${t.confirmedBy} IS NOT NULL AND ${t.confirmedAt} IS NOT NULL)`,
    ),
    check(
      'payouts_snapshot_status_check',
      sql`${t.status} NOT IN ('confirmed', 'reversed') OR (${t.fxRate} IS NOT NULL AND ${t.amountNpr} IS NOT NULL)`,
    ),
    check(
      'payouts_rejection_reason_check',
      sql`${t.status} <> 'rejected' OR (${t.rejectionReason} IS NOT NULL AND btrim(${t.rejectionReason}) <> '')`,
    ),
    check(
      'payouts_reversal_check',
      sql`(${t.status} = 'reversed') = (${t.reversalReason} IS NOT NULL AND ${t.reversedBy} IS NOT NULL AND ${t.reversedAt} IS NOT NULL)`,
    ),
    check(
      'payouts_number_complete_check',
      sql`(${t.number} IS NULL) = (${t.seq} IS NULL) AND (${t.number} IS NULL) = (${t.fiscalYear} IS NULL)`,
    ),
    check(
      'payouts_number_status_check',
      sql`(${t.status} IN ('confirmed', 'reversed')) = (${t.number} IS NOT NULL)`,
    ),
    check(
      'payouts_number_format_check',
      sql`${t.number} IS NULL OR (${t.number} LIKE 'PV-%' AND ${t.seq} >= 1)`,
    ),
  ],
);

export const payoutLines = appSchema.table(
  'payout_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    payoutId: uuid('payout_id').notNull(),
    lineNo: integer('line_no').notNull(),
    sourceKind: text('source_kind', { enum: PAYOUT_LINE_SOURCE_KINDS }).notNull(),
    paymentRequestLineId: uuid('payment_request_line_id'),
    openItemId: uuid('open_item_id'),
    handoffId: uuid('handoff_id'),
    /** 0615 (F21); payout_lines_tax_payment_fk is SQL only (tax.ts imports this file). */
    taxPaymentId: uuid('tax_payment_id'),
    payslipId: uuid('payslip_id'),
    amount: money('amount').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('payout_lines_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('payout_lines_tenant_org_payout_line_no_unique').on(
      t.tenantId,
      t.organizationId,
      t.payoutId,
      t.lineNo,
    ),
    foreignKey({
      name: 'payout_lines_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'payout_lines_payout_fk',
      columns: [t.tenantId, t.organizationId, t.payoutId],
      foreignColumns: [payouts.tenantId, payouts.organizationId, payouts.id],
    }),
    foreignKey({
      name: 'payout_lines_payment_request_line_fk',
      columns: [t.tenantId, t.organizationId, t.paymentRequestLineId],
      foreignColumns: [
        paymentRequestLines.tenantId,
        paymentRequestLines.organizationId,
        paymentRequestLines.id,
      ],
    }),
    foreignKey({
      name: 'payout_lines_open_item_fk',
      columns: [t.tenantId, t.organizationId, t.openItemId],
      foreignColumns: [openItems.tenantId, openItems.organizationId, openItems.id],
    }),
    foreignKey({
      name: 'payout_lines_handoff_fk',
      columns: [t.tenantId, t.organizationId, t.handoffId],
      foreignColumns: [
        expensePaymentHandoffs.tenantId,
        expensePaymentHandoffs.organizationId,
        expensePaymentHandoffs.id,
      ],
    }),
    foreignKey({
      name: 'payout_lines_payslip_fk',
      columns: [t.tenantId, t.organizationId, t.payslipId],
      foreignColumns: [payslips.tenantId, payslips.organizationId, payslips.id],
    }),
    index('payout_lines_tenant_org_payslip_idx').on(t.tenantId, t.organizationId, t.payslipId),
    index('payout_lines_tenant_org_open_item_idx').on(t.tenantId, t.organizationId, t.openItemId),
    index('payout_lines_tenant_org_handoff_idx').on(t.tenantId, t.organizationId, t.handoffId),
    index('payout_lines_tenant_org_tax_payment_idx').on(
      t.tenantId,
      t.organizationId,
      t.taxPaymentId,
    ),
    index('payout_lines_tenant_org_request_line_idx').on(
      t.tenantId,
      t.organizationId,
      t.paymentRequestLineId,
    ),
    check(
      'payout_lines_source_kind_check',
      sql`${t.sourceKind} in ('payment_request_line', 'open_item', 'advance', 'people_handoff', 'tax_liability', 'payslip')`,
    ),
    check('payout_lines_line_no_check', sql`${t.lineNo} >= 1`),
    check('payout_lines_amount_check', sql`${t.amount} > 0`),
    check(
      'payout_lines_source_check',
      sql`(${t.sourceKind} = 'payment_request_line') = (${t.paymentRequestLineId} IS NOT NULL) AND (${t.sourceKind} <> 'open_item' OR ${t.openItemId} IS NOT NULL) AND (${t.sourceKind} = 'people_handoff') = (${t.handoffId} IS NOT NULL) AND (${t.sourceKind} = 'tax_liability') = (${t.taxPaymentId} IS NOT NULL) AND (${t.sourceKind} = 'payslip') = (${t.payslipId} IS NOT NULL)`,
    ),
  ],
);

export const payoutProofs = appSchema.table(
  'payout_proofs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    payoutId: uuid('payout_id').notNull(),
    documentId: uuid('document_id').notNull(),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('payout_proofs_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('payout_proofs_tenant_org_payout_document_unique').on(
      t.tenantId,
      t.organizationId,
      t.payoutId,
      t.documentId,
    ),
    foreignKey({
      name: 'payout_proofs_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'payout_proofs_payout_fk',
      columns: [t.tenantId, t.organizationId, t.payoutId],
      foreignColumns: [payouts.tenantId, payouts.organizationId, payouts.id],
    }),
    foreignKey({
      name: 'payout_proofs_document_fk',
      columns: [t.tenantId, t.organizationId, t.documentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
    foreignKey({
      name: 'payout_proofs_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('payout_proofs_tenant_org_document_idx').on(t.tenantId, t.organizationId, t.documentId),
  ],
);

export type PayoutRow = typeof payouts.$inferSelect;
export type PayoutLineRow = typeof payoutLines.$inferSelect;
export type PayoutPayeeKind = (typeof PAYOUT_PAYEE_KINDS)[number];
export type PayoutLineSourceKind = (typeof PAYOUT_LINE_SOURCE_KINDS)[number];
