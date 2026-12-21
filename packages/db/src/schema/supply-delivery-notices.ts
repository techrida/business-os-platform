import { sql } from 'drizzle-orm';
import {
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

import { documents } from './documents.js';
import { users } from './identity.js';
import { appSchema, organizations, partyRoles, tenants } from './platform.js';
import { purchaseOrderLines, purchaseOrders, receipts } from './procurement-orders.js';
import { vendorAccounts } from './vendors.js';

export const VENDOR_DELIVERY_NOTICE_STATUSES = ['submitted', 'received', 'withdrawn'] as const;

const entityColumns = () => ({
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  organizationId: uuid('organization_id').notNull(),
});

/** A vendor's notice that goods are on the way (0710). */
export const vendorDeliveryNotices = appSchema.table(
  'vendor_delivery_notices',
  {
    ...entityColumns(),
    purchaseOrderId: uuid('purchase_order_id').notNull(),
    /** Nullable by the tenancy rule; vendor_delivery_notices_vendor_check makes it required. */
    vendorPartyId: uuid('vendor_party_id'),
    /** Always 'vendor' (stored generated), so the parties FK refuses a customer. Not inserted. */
    vendorPartyKind: text('vendor_party_kind').generatedAlwaysAs(sql`'vendor'`),
    vendorReference: text('vendor_reference').notNull(),
    dispatchedOn: date('dispatched_on', { mode: 'string' }).notNull(),
    expectedOn: date('expected_on', { mode: 'string' }),
    note: text('note'),
    status: text('status', { enum: VENDOR_DELIVERY_NOTICE_STATUSES })
      .notNull()
      .default('submitted'),
    receiptId: uuid('receipt_id'),
    submittedByUserId: uuid('submitted_by_user_id').notNull(),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('vendor_delivery_notices_tenant_id_unique').on(t.tenantId, t.id),
    unique('vendor_delivery_notices_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'vendor_delivery_notices_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'vendor_delivery_notices_vendor_party_fk',
      columns: [t.tenantId, t.vendorPartyId, t.vendorPartyKind],
      foreignColumns: [partyRoles.tenantId, partyRoles.partyId, partyRoles.role],
    }),
    foreignKey({
      name: 'vendor_delivery_notices_vendor_account_fk',
      columns: [t.tenantId, t.organizationId, t.vendorPartyId],
      foreignColumns: [
        vendorAccounts.tenantId,
        vendorAccounts.organizationId,
        vendorAccounts.vendorId,
      ],
    }),
    foreignKey({
      name: 'vendor_delivery_notices_purchase_order_fk',
      columns: [t.tenantId, t.organizationId, t.vendorPartyId, t.purchaseOrderId],
      foreignColumns: [
        purchaseOrders.tenantId,
        purchaseOrders.organizationId,
        purchaseOrders.vendorId,
        purchaseOrders.id,
      ],
    }),
    foreignKey({
      name: 'vendor_delivery_notices_receipt_fk',
      columns: [t.tenantId, t.organizationId, t.purchaseOrderId, t.receiptId],
      foreignColumns: [
        receipts.tenantId,
        receipts.organizationId,
        receipts.purchaseOrderId,
        receipts.id,
      ],
    }),
    foreignKey({
      name: 'vendor_delivery_notices_submitted_by_fk',
      columns: [t.tenantId, t.submittedByUserId],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('vendor_delivery_notices_vendor_check', sql`${t.vendorPartyId} IS NOT NULL`),
    check(
      'vendor_delivery_notices_status_check',
      sql`${t.status} in ('submitted', 'received', 'withdrawn')`,
    ),
    check(
      'vendor_delivery_notices_received_check',
      sql`(${t.status} = 'received') = (${t.receiptId} IS NOT NULL)`,
    ),
    check(
      'vendor_delivery_notices_withdrawn_check',
      sql`(${t.status} = 'withdrawn') = (${t.withdrawnAt} IS NOT NULL)`,
    ),
    check(
      'vendor_delivery_notices_reference_check',
      sql`btrim(${t.vendorReference}) <> '' AND length(${t.vendorReference}) <= 100`,
    ),
    check('vendor_delivery_notices_version_check', sql`${t.version} >= 1`),
    index('vendor_delivery_notices_tenant_vendor_party_idx').on(t.tenantId, t.vendorPartyId),
    index('vendor_delivery_notices_tenant_org_po_idx').on(
      t.tenantId,
      t.organizationId,
      t.purchaseOrderId,
    ),
  ],
);

/** The challan and photos of a notice (0710). Owner type of the documents: vendor_portal_intake. */
export const vendorDeliveryNoticeDocuments = appSchema.table(
  'vendor_delivery_notice_documents',
  {
    ...entityColumns(),
    vendorDeliveryNoticeId: uuid('vendor_delivery_notice_id').notNull(),
    documentId: uuid('document_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('vendor_delivery_notice_documents_tenant_id_unique').on(t.tenantId, t.id),
    unique('vendor_delivery_notice_documents_tenant_org_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.id,
    ),
    unique('vendor_delivery_notice_documents_tenant_notice_document_unique').on(
      t.tenantId,
      t.vendorDeliveryNoticeId,
      t.documentId,
    ),
    foreignKey({
      name: 'vendor_delivery_notice_documents_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'vendor_delivery_notice_documents_notice_fk',
      columns: [t.tenantId, t.organizationId, t.vendorDeliveryNoticeId],
      foreignColumns: [
        vendorDeliveryNotices.tenantId,
        vendorDeliveryNotices.organizationId,
        vendorDeliveryNotices.id,
      ],
    }),
    foreignKey({
      name: 'vendor_delivery_notice_documents_document_fk',
      columns: [t.tenantId, t.organizationId, t.documentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
  ],
);

/** Optional per-line quantities of a notice (0710). */
export const vendorDeliveryNoticeLines = appSchema.table(
  'vendor_delivery_notice_lines',
  {
    ...entityColumns(),
    vendorDeliveryNoticeId: uuid('vendor_delivery_notice_id').notNull(),
    purchaseOrderId: uuid('purchase_order_id').notNull(),
    poLineId: uuid('po_line_id').notNull(),
    quantity: numeric('quantity', { precision: 18, scale: 4 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('vendor_delivery_notice_lines_tenant_id_unique').on(t.tenantId, t.id),
    unique('vendor_delivery_notice_lines_tenant_org_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.id,
    ),
    unique('vendor_delivery_notice_lines_tenant_notice_po_line_unique').on(
      t.tenantId,
      t.vendorDeliveryNoticeId,
      t.poLineId,
    ),
    foreignKey({
      name: 'vendor_delivery_notice_lines_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'vendor_delivery_notice_lines_notice_fk',
      columns: [t.tenantId, t.organizationId, t.vendorDeliveryNoticeId],
      foreignColumns: [
        vendorDeliveryNotices.tenantId,
        vendorDeliveryNotices.organizationId,
        vendorDeliveryNotices.id,
      ],
    }),
    foreignKey({
      name: 'vendor_delivery_notice_lines_po_line_fk',
      columns: [t.tenantId, t.organizationId, t.purchaseOrderId, t.poLineId],
      foreignColumns: [
        purchaseOrderLines.tenantId,
        purchaseOrderLines.organizationId,
        purchaseOrderLines.purchaseOrderId,
        purchaseOrderLines.id,
      ],
    }),
    check('vendor_delivery_notice_lines_quantity_check', sql`${t.quantity} > 0`),
  ],
);
