// app.invoice_time_entries (P7 C23, migration 0935): the approved time entries a T&M invoice bills.
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  numeric,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { invoiceLines, invoices } from './invoicing.js';
import { appSchema, organizations, tenants } from './platform.js';
import { timesheetEntries } from './projects.js';

export const INVOICE_TIME_RATE_SOURCES = ['project_rate', 'rate_card'] as const;
export const INVOICE_TIME_RELEASE_REASONS = ['draft_discarded', 'full_credit_note'] as const;

export const invoiceTimeEntries = appSchema.table(
  'invoice_time_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    invoiceId: uuid('invoice_id').notNull(),
    invoiceLineId: uuid('invoice_line_id').notNull(),
    timesheetEntryId: uuid('timesheet_entry_id').notNull(),
    personName: text('person_name').notNull(),
    hours: numeric('hours', { precision: 5, scale: 2 }).notNull(),
    rate: numeric('rate', { precision: 18, scale: 6 }).notNull(),
    rateSource: text('rate_source', { enum: INVOICE_TIME_RATE_SOURCES }).notNull(),
    amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    releaseReason: text('release_reason', { enum: INVOICE_TIME_RELEASE_REASONS }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('invoice_time_entries_tenant_id_unique').on(t.tenantId, t.id),
    unique('invoice_time_entries_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'invoice_time_entries_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'invoice_time_entries_invoice_fk',
      columns: [t.tenantId, t.organizationId, t.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.organizationId, invoices.id],
    }),
    foreignKey({
      name: 'invoice_time_entries_invoice_line_fk',
      columns: [t.tenantId, t.organizationId, t.invoiceLineId],
      foreignColumns: [invoiceLines.tenantId, invoiceLines.organizationId, invoiceLines.id],
    }),
    foreignKey({
      name: 'invoice_time_entries_timesheet_entry_fk',
      columns: [t.tenantId, t.organizationId, t.timesheetEntryId],
      foreignColumns: [
        timesheetEntries.tenantId,
        timesheetEntries.organizationId,
        timesheetEntries.id,
      ],
    }),
    check('invoice_time_entries_person_name_check', sql`length(btrim(${t.personName})) > 0`),
    check('invoice_time_entries_hours_check', sql`${t.hours} > 0`),
    check('invoice_time_entries_rate_check', sql`${t.rate} > 0`),
    check(
      'invoice_time_entries_rate_source_check',
      sql`${t.rateSource} in ('project_rate', 'rate_card')`,
    ),
    check('invoice_time_entries_amount_check', sql`${t.amount} = round(${t.hours} * ${t.rate}, 2)`),
    check(
      'invoice_time_entries_release_reason_check',
      sql`${t.releaseReason} in ('draft_discarded', 'full_credit_note')`,
    ),
    check(
      'invoice_time_entries_released_check',
      sql`(${t.releasedAt} IS NULL) = (${t.releaseReason} IS NULL)`,
    ),
    uniqueIndex('invoice_time_entries_one_live_idx')
      .on(t.tenantId, t.organizationId, t.timesheetEntryId)
      .where(sql`${t.releasedAt} IS NULL`),
    index('invoice_time_entries_tenant_org_invoice_idx').on(
      t.tenantId,
      t.organizationId,
      t.invoiceId,
    ),
  ],
);
