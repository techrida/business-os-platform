// Drizzle table for migration 0870_payment_intended_invoices: the invoices a customer says a payment is for (C18).
// The SQL migrations are the source of truth; this file only types the queries, so keep the two in step
// (payment-intended-invoices-schema.test.ts compares them). Entity-owned.
import { foreignKey, index, timestamp, unique, uuid } from 'drizzle-orm/pg-core';

import { invoices } from './invoicing.js';
import { payments } from './payments.js';
import { appSchema, organizations, tenants } from './platform.js';

/** An invoice the customer said a payment is for (C18). A hint for Finance, never an allocation. Written once. */
export const paymentIntendedInvoices = appSchema.table(
  'payment_intended_invoices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    paymentId: uuid('payment_id').notNull(),
    invoiceId: uuid('invoice_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('payment_intended_invoices_tenant_id_unique').on(t.tenantId, t.id),
    unique('payment_intended_invoices_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('payment_intended_invoices_tenant_org_payment_invoice_unique').on(
      t.tenantId,
      t.organizationId,
      t.paymentId,
      t.invoiceId,
    ),
    foreignKey({
      name: 'payment_intended_invoices_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'payment_intended_invoices_payment_fk',
      columns: [t.tenantId, t.organizationId, t.paymentId],
      foreignColumns: [payments.tenantId, payments.organizationId, payments.id],
    }),
    foreignKey({
      name: 'payment_intended_invoices_invoice_fk',
      columns: [t.tenantId, t.organizationId, t.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.organizationId, invoices.id],
    }),
    index('payment_intended_invoices_tenant_org_invoice_idx').on(
      t.tenantId,
      t.organizationId,
      t.invoiceId,
    ),
  ],
);
