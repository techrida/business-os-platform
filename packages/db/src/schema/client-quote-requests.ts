// Drizzle tables for migration 0984_client_catalog_and_quote_requests: the per-client catalogue visibility
// lists and the customer quote requests (RFQs) staff convert into quotations. The SQL is the source of truth;
// this file only types the queries, so keep the two in step (a change is a new migration, never an edit of an
// old one). client-quote-requests-schema.test.ts compares them.
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  numeric,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { customers } from './crm.js';
import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';
import { quotations } from './quotations.js';
import { catalogItems } from './supply-catalogue.js';

export const QUOTE_REQUEST_STATUSES = ['requested', 'converted', 'dismissed'] as const;
export type QuoteRequestStatus = (typeof QUOTE_REQUEST_STATUSES)[number];

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
};

/** One customer's choice between the organisation default list and its own list (0984). */
export const clientCatalogSettings = appSchema.table(
  'client_catalog_settings',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    customerId: uuid('customer_id').notNull(),
    useCustomItems: boolean('use_custom_items').notNull().default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid('updated_by'),
  },
  (t) => [
    primaryKey({ name: 'client_catalog_settings_pkey', columns: [t.tenantId, t.customerId] }),
    foreignKey({
      name: 'client_catalog_settings_customer_fk',
      columns: [t.tenantId, t.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'client_catalog_settings_updated_by_fk',
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
  ],
);

/**
 * The catalogue items visible in the portal. `customerId` null is the organisation default shared by every
 * client; a non-null value is that client's own list. The partial unique indexes keep one row per item per list.
 */
export const clientCatalogItems = appSchema.table(
  'client_catalog_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    customerId: uuid('customer_id'),
    catalogItemId: uuid('catalog_item_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid('created_by'),
  },
  (t) => [
    unique('client_catalog_items_tenant_id_unique').on(t.tenantId, t.id),
    foreignKey({
      name: 'client_catalog_items_customer_fk',
      columns: [t.tenantId, t.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'client_catalog_items_catalog_item_fk',
      columns: [t.tenantId, t.catalogItemId],
      foreignColumns: [catalogItems.tenantId, catalogItems.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'client_catalog_items_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    uniqueIndex('client_catalog_items_org_default_unique')
      .on(t.tenantId, t.catalogItemId)
      .where(sql`${t.customerId} IS NULL`),
    uniqueIndex('client_catalog_items_customer_unique')
      .on(t.tenantId, t.customerId, t.catalogItemId)
      .where(sql`${t.customerId} IS NOT NULL`),
    index('client_catalog_items_tenant_customer_idx').on(t.tenantId, t.customerId),
  ],
);

/** A customer's request for a quotation (RFQ). Stamped with the acting entity; converted links the quotation. */
export const quoteRequests = appSchema.table(
  'quote_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    requestNumber: text('request_number').notNull(),
    status: text('status', { enum: QUOTE_REQUEST_STATUSES }).notNull().default('requested'),
    notes: text('notes'),
    currencyCode: text('currency_code').notNull().default('NPR'),
    convertedQuotationId: uuid('converted_quotation_id'),
    requestedByUserId: uuid('requested_by_user_id').notNull(),
    ...timestamps,
  },
  (t) => [
    unique('quote_requests_tenant_id_unique').on(t.tenantId, t.id),
    unique('quote_requests_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('quote_requests_tenant_org_number_unique').on(
      t.tenantId,
      t.organizationId,
      t.requestNumber,
    ),
    foreignKey({
      name: 'quote_requests_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'quote_requests_customer_fk',
      columns: [t.tenantId, t.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }),
    foreignKey({
      name: 'quote_requests_converted_quotation_fk',
      columns: [t.tenantId, t.organizationId, t.convertedQuotationId],
      foreignColumns: [quotations.tenantId, quotations.organizationId, quotations.id],
    }),
    foreignKey({
      name: 'quote_requests_requested_by_fk',
      columns: [t.tenantId, t.requestedByUserId],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('quote_requests_tenant_org_status_created_idx').on(
      t.tenantId,
      t.organizationId,
      t.status,
      t.createdAt,
    ),
    index('quote_requests_tenant_org_customer_idx').on(t.tenantId, t.organizationId, t.customerId),
    index('quote_requests_tenant_org_created_idx').on(t.tenantId, t.organizationId, t.createdAt),
    check(
      'quote_requests_status_check',
      sql`${t.status} in ('requested', 'converted', 'dismissed')`,
    ),
    check('quote_requests_currency_code_check', sql`${t.currencyCode} in ('NPR', 'INR', 'USD')`),
    check(
      'quote_requests_converted_check',
      sql`(${t.status} = 'converted') = (${t.convertedQuotationId} IS NOT NULL)`,
    ),
    check(
      'quote_requests_request_number_check',
      sql`length(btrim(${t.requestNumber})) BETWEEN 1 AND 40`,
    ),
    check('quote_requests_notes_check', sql`${t.notes} IS NULL OR length(${t.notes}) <= 4000`),
  ],
);

/** One requested item of a quote request. `unitPrice` is the server's snapshot; null for custom items. */
export const quoteRequestLines = appSchema.table(
  'quote_request_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    quoteRequestId: uuid('quote_request_id').notNull(),
    lineOrder: integer('line_order').notNull(),
    catalogItemId: uuid('catalog_item_id'),
    itemName: text('item_name').notNull(),
    quantity: numeric('quantity', { precision: 18, scale: 4 }).notNull(),
    unitPrice: numeric('unit_price', { precision: 18, scale: 2 }),
    notes: text('notes'),
  },
  (t) => [
    unique('quote_request_lines_tenant_id_unique').on(t.tenantId, t.id),
    unique('quote_request_lines_tenant_request_order_unique').on(
      t.tenantId,
      t.quoteRequestId,
      t.lineOrder,
    ),
    foreignKey({
      name: 'quote_request_lines_request_fk',
      columns: [t.tenantId, t.quoteRequestId],
      foreignColumns: [quoteRequests.tenantId, quoteRequests.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'quote_request_lines_catalog_item_fk',
      columns: [t.tenantId, t.catalogItemId],
      foreignColumns: [catalogItems.tenantId, catalogItems.id],
    }),
    check('quote_request_lines_line_order_check', sql`${t.lineOrder} >= 1`),
    check(
      'quote_request_lines_item_name_check',
      sql`length(btrim(${t.itemName})) BETWEEN 1 AND 500`,
    ),
    check('quote_request_lines_quantity_check', sql`${t.quantity} > 0`),
    check(
      'quote_request_lines_unit_price_check',
      sql`${t.unitPrice} IS NULL OR ${t.unitPrice} >= 0`,
    ),
    check(
      'quote_request_lines_custom_price_check',
      sql`${t.catalogItemId} IS NOT NULL OR ${t.unitPrice} IS NULL`,
    ),
    check('quote_request_lines_notes_check', sql`${t.notes} IS NULL OR length(${t.notes}) <= 1000`),
  ],
);
