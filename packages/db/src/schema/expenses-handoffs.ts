// Payment handoffs between People and Finance (P7 unit H15). SQL source: migrations/0440_expense_payment_handoffs.sql
// (names must match). People writes open and cancelled; Finance moves the rest through ExpensePayoutPort.
import { sql } from 'drizzle-orm';
import {
  check,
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

import { employees } from './people.js';
import { appSchema, organizations, tenants } from './platform.js';

export const EXPENSE_HANDOFF_KINDS = [
  'expense_reimbursement',
  'advance_disbursement',
  'advance_refund_due',
  'advance_payroll_recovery',
] as const;
export const EXPENSE_HANDOFF_SOURCE_TYPES = ['expense_claim', 'travel_advance'] as const;
export const EXPENSE_HANDOFF_DIRECTIONS = ['pay_employee', 'collect_from_employee'] as const;
export const EXPENSE_HANDOFF_STATUSES = ['open', 'picked', 'done', 'cancelled'] as const;

export const expensePaymentHandoffs = appSchema.table(
  'expense_payment_handoffs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    kind: text('kind', { enum: EXPENSE_HANDOFF_KINDS }).notNull(),
    sourceType: text('source_type', { enum: EXPENSE_HANDOFF_SOURCE_TYPES }).notNull(),
    sourceId: uuid('source_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    direction: text('direction', { enum: EXPENSE_HANDOFF_DIRECTIONS }).notNull(),
    amountNpr: numeric('amount_npr', { precision: 18, scale: 2 }).notNull(),
    status: text('status', { enum: EXPENSE_HANDOFF_STATUSES }).notNull().default('open'),
    financeRefId: uuid('finance_ref_id'),
    financeReference: text('finance_reference'),
    pickedAt: timestamp('picked_at', { withTimezone: true }),
    doneAt: timestamp('done_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    reopenCount: integer('reopen_count').notNull().default(0),
    reopenReason: text('reopen_reason'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('expense_payment_handoffs_tenant_id_unique').on(t.tenantId, t.id),
    unique('expense_payment_handoffs_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'expense_payment_handoffs_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'expense_payment_handoffs_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    check(
      'expense_payment_handoffs_kind_check',
      sql`${t.kind} in ('expense_reimbursement', 'advance_disbursement', 'advance_refund_due', 'advance_payroll_recovery')`,
    ),
    check(
      'expense_payment_handoffs_source_type_check',
      sql`(${t.kind} = 'expense_reimbursement' AND ${t.sourceType} = 'expense_claim') OR (${t.kind} <> 'expense_reimbursement' AND ${t.sourceType} = 'travel_advance')`,
    ),
    check(
      'expense_payment_handoffs_direction_check',
      sql`(${t.kind} in ('expense_reimbursement', 'advance_disbursement') AND ${t.direction} = 'pay_employee') OR (${t.kind} in ('advance_refund_due', 'advance_payroll_recovery') AND ${t.direction} = 'collect_from_employee')`,
    ),
    check(
      'expense_payment_handoffs_status_check',
      sql`${t.status} in ('open', 'picked', 'done', 'cancelled')`,
    ),
    check('expense_payment_handoffs_amount_check', sql`${t.amountNpr} > 0`),
    check(
      'expense_payment_handoffs_done_check',
      sql`(${t.status} = 'done') = (${t.doneAt} IS NOT NULL)`,
    ),
    check('expense_payment_handoffs_reopen_count_check', sql`${t.reopenCount} >= 0`),
    check('expense_payment_handoffs_version_check', sql`${t.version} >= 1`),
    uniqueIndex('expense_payment_handoffs_live_source_unique')
      .on(t.tenantId, t.organizationId, t.kind, t.sourceType, t.sourceId)
      .where(sql`${t.status} <> 'cancelled'`),
    index('expense_payment_handoffs_tenant_org_status_idx').on(
      t.tenantId,
      t.organizationId,
      t.status,
      t.kind,
    ),
    index('expense_payment_handoffs_tenant_org_employee_idx').on(
      t.tenantId,
      t.organizationId,
      t.employeeId,
    ),
  ],
);
