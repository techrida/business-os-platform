// Drizzle table for migration 0885_invoice_holds: a dispute or an on-hold flag on an issued invoice (unit C24, US-310).
// The SQL migration is the source of truth; this file only types the queries, so keep the two in step
// (invoice-holds-schema.test.ts compares them). Entity-owned. The partial index's WHERE clause is modelled, but drizzle
// does not check it against the SQL.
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

import { users } from './identity.js';
import { invoices } from './invoicing.js';
import { appSchema, organizations, tenants } from './platform.js';

/** `dispute`: the customer disagrees with the invoice; `on_hold`: chasing is paused for another reason. */
export const INVOICE_HOLD_KINDS = ['dispute', 'on_hold'] as const;
/** open until someone resolves it with a note. */
export const INVOICE_HOLD_STATUSES = ['open', 'resolved'] as const;

export const invoiceHolds = appSchema.table(
  'invoice_holds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    invoiceId: uuid('invoice_id').notNull(),
    kind: text('kind', { enum: INVOICE_HOLD_KINDS }).notNull(),
    reason: text('reason').notNull(),
    /** In the invoice's currency; null when no amount was named. */
    amountDisputed: numeric('amount_disputed', { precision: 18, scale: 2 }),
    status: text('status', { enum: INVOICE_HOLD_STATUSES }).notNull().default('open'),
    openedBy: uuid('opened_by').notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedBy: uuid('resolved_by'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolution: text('resolution'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'invoice_holds_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    unique('invoice_holds_tenant_id_unique').on(t.tenantId, t.id),
    unique('invoice_holds_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'invoice_holds_invoice_fk',
      columns: [t.tenantId, t.organizationId, t.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.organizationId, invoices.id],
    }),
    foreignKey({
      name: 'invoice_holds_opened_by_fk',
      columns: [t.tenantId, t.openedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'invoice_holds_resolved_by_fk',
      columns: [t.tenantId, t.resolvedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('invoice_holds_kind_check', sql`${t.kind} IN ('dispute', 'on_hold')`),
    check(
      'invoice_holds_reason_check',
      sql`btrim(${t.reason}) <> '' AND length(${t.reason}) <= 1000`,
    ),
    check(
      'invoice_holds_amount_disputed_check',
      sql`${t.amountDisputed} IS NULL OR ${t.amountDisputed} > 0`,
    ),
    check('invoice_holds_status_check', sql`${t.status} IN ('open', 'resolved')`),
    check(
      'invoice_holds_resolution_check',
      sql`${t.resolution} IS NULL OR length(${t.resolution}) BETWEEN 1 AND 1000`,
    ),
    check(
      'invoice_holds_resolved_check',
      sql`(${t.status} = 'resolved') = (${t.resolvedBy} IS NOT NULL AND ${t.resolvedAt} IS NOT NULL AND ${t.resolution} IS NOT NULL)`,
    ),
    check('invoice_holds_version_check', sql`${t.version} >= 1`),
    uniqueIndex('invoice_holds_one_open_idx')
      .on(t.tenantId, t.organizationId, t.invoiceId)
      .where(sql`${t.status} = 'open'`),
    index('invoice_holds_tenant_org_invoice_idx').on(t.tenantId, t.organizationId, t.invoiceId),
  ],
);
