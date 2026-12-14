// Travel advances (P7 unit H16). SQL source: migrations/0450_travel_advances.sql (names must match).
import { sql } from 'drizzle-orm';
import {
  boolean,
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
import { costCenters } from './cost-centers.js';
import { employees } from './people.js';
import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';
import { projects } from './projects.js';

export const TRAVEL_ADVANCE_STATUSES = [
  'draft',
  'submitted',
  'returned',
  'rejected',
  'cancelled',
  'approved',
  'disbursed',
  'settled',
] as const;
export const ADVANCE_LEDGER_ENTRY_KINDS = [
  'disbursed',
  'claim_applied',
  'refund_received',
  'payroll_recovered',
  'written_off',
] as const;
export const ADVANCE_LEDGER_SOURCE_TYPES = [
  'expense_payment_handoff',
  'expense_claim',
  'payroll_input_line',
  'manual',
] as const;

export const travelAdvances = appSchema.table(
  'travel_advances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    number: text('number').notNull(),
    employeeId: uuid('employee_id').notNull(),
    purpose: text('purpose').notNull(),
    destination: text('destination').notNull(),
    tripStart: date('trip_start', { mode: 'string' }).notNull(),
    tripEnd: date('trip_end', { mode: 'string' }).notNull(),
    currency: char('currency', { length: 3 }).notNull().default('NPR'),
    amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
    fxRate: numeric('fx_rate', { precision: 18, scale: 6 }).notNull(),
    fxRateDate: date('fx_rate_date', { mode: 'string' }).notNull(),
    fxRateSource: text('fx_rate_source').notNull(),
    amountNpr: numeric('amount_npr', { precision: 18, scale: 2 }).notNull(),
    costCenterId: uuid('cost_center_id').notNull(),
    projectId: uuid('project_id'),
    settlementDueDate: date('settlement_due_date', { mode: 'string' }),
    overPolicy: boolean('over_policy').notNull().default(false),
    status: text('status', { enum: TRAVEL_ADVANCE_STATUSES }).notNull().default('draft'),
    approvalRequestId: uuid('approval_request_id'),
    filedBy: uuid('filed_by').notNull(),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    disbursedAt: timestamp('disbursed_at', { withTimezone: true }),
    settledAt: timestamp('settled_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('travel_advances_tenant_id_unique').on(t.tenantId, t.id),
    unique('travel_advances_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('travel_advances_tenant_org_number_unique').on(t.tenantId, t.organizationId, t.number),
    foreignKey({
      name: 'travel_advances_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'travel_advances_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'travel_advances_cost_center_fk',
      columns: [t.tenantId, t.organizationId, t.costCenterId],
      foreignColumns: [costCenters.tenantId, costCenters.organizationId, costCenters.id],
    }),
    foreignKey({
      name: 'travel_advances_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'travel_advances_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.approvalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    foreignKey({
      name: 'travel_advances_filed_by_user_fk',
      columns: [t.tenantId, t.filedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'travel_advances_status_check',
      sql`${t.status} in ('draft', 'submitted', 'returned', 'rejected', 'cancelled', 'approved', 'disbursed', 'settled')`,
    ),
    check('travel_advances_currency_check', sql`${t.currency} in ('NPR', 'INR', 'USD')`),
    check(
      'travel_advances_amount_check',
      sql`${t.amount} > 0 AND ${t.amountNpr} > 0 AND ${t.fxRate} > 0`,
    ),
    check('travel_advances_trip_check', sql`${t.tripEnd} >= ${t.tripStart}`),
    check('travel_advances_version_check', sql`${t.version} >= 1`),
    index('travel_advances_tenant_org_employee_idx').on(
      t.tenantId,
      t.organizationId,
      t.employeeId,
      t.createdAt,
    ),
    index('travel_advances_tenant_org_status_due_idx').on(
      t.tenantId,
      t.organizationId,
      t.status,
      t.settlementDueDate,
    ),
  ],
);

export const advanceLedgerEntries = appSchema.table(
  'advance_ledger_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    advanceId: uuid('advance_id').notNull(),
    entryKind: text('entry_kind', { enum: ADVANCE_LEDGER_ENTRY_KINDS }).notNull(),
    amountNpr: numeric('amount_npr', { precision: 18, scale: 2 }).notNull(),
    sourceType: text('source_type', { enum: ADVANCE_LEDGER_SOURCE_TYPES }).notNull(),
    sourceId: uuid('source_id').notNull(),
    entryDate: date('entry_date', { mode: 'string' }).notNull(),
    note: text('note'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('advance_ledger_entries_tenant_id_unique').on(t.tenantId, t.id),
    unique('advance_ledger_entries_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('advance_ledger_entries_source_unique').on(
      t.tenantId,
      t.organizationId,
      t.sourceType,
      t.sourceId,
      t.entryKind,
    ),
    foreignKey({
      name: 'advance_ledger_entries_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'advance_ledger_entries_advance_fk',
      columns: [t.tenantId, t.organizationId, t.advanceId],
      foreignColumns: [travelAdvances.tenantId, travelAdvances.organizationId, travelAdvances.id],
    }),
    foreignKey({
      name: 'advance_ledger_entries_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'advance_ledger_entries_entry_kind_check',
      sql`${t.entryKind} in ('disbursed', 'claim_applied', 'refund_received', 'payroll_recovered', 'written_off')`,
    ),
    check(
      'advance_ledger_entries_source_type_check',
      sql`${t.sourceType} in ('expense_payment_handoff', 'expense_claim', 'payroll_input_line', 'manual')`,
    ),
    check(
      'advance_ledger_entries_sign_check',
      sql`(${t.entryKind} = 'disbursed' AND ${t.amountNpr} > 0) OR (${t.entryKind} <> 'disbursed' AND ${t.amountNpr} < 0)`,
    ),
    index('advance_ledger_entries_tenant_org_advance_date_idx').on(
      t.tenantId,
      t.organizationId,
      t.advanceId,
      t.entryDate,
    ),
  ],
);
