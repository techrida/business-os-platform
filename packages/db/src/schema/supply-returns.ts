// Customer returns and returns to vendors (P7 unit S34; migration 0810). One table for both kinds; S35 adds no
// migration. The SQL migration is the source of truth; this file only types the queries.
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

import { users } from './identity.js';
import { appSchema, organizations, partyRoles, tenants } from './platform.js';
import { purchaseOrders, receiptLines, receipts } from './procurement-orders.js';
import { catalogItems } from './supply-catalogue.js';
import { deliveryOrderLines, deliveryOrders } from './supply-deliveries.js';
import { stockSerials } from './supply-serials.js';
import { stockBatches } from './supply-stock.js';
import { warehouseLocations, warehouses } from './supply-warehouses.js';

export const STOCK_RETURN_KINDS = ['customer', 'vendor'] as const;
export const CUSTOMER_RETURN_STATUSES = [
  'draft',
  'authorised',
  'received',
  'closed',
  'cancelled',
] as const;
export const VENDOR_RETURN_STATUSES = ['draft', 'dispatched', 'settled', 'cancelled'] as const;
export const STOCK_RETURN_STATUSES = [
  'draft',
  'authorised',
  'received',
  'closed',
  'dispatched',
  'settled',
  'cancelled',
] as const;
export const STOCK_RETURN_DISPOSITIONS = ['restock', 'scrap', 'return_to_vendor'] as const;

const qty = (name: string) => numeric(name, { precision: 18, scale: 4 });
const money = (name: string) => numeric(name, { precision: 18, scale: 2 });
const ts = (name: string) => timestamp(name, { withTimezone: true });

export const stockReturns = appSchema.table(
  'stock_returns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    kind: text('kind', { enum: STOCK_RETURN_KINDS }).notNull(),
    deliveryOrderId: uuid('delivery_order_id'),
    purchaseOrderId: uuid('purchase_order_id'),
    partyId: uuid('party_id').notNull(),
    partyKind: text('party_kind', { enum: STOCK_RETURN_KINDS }).notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    reason: text('reason').notNull(),
    status: text('status', { enum: STOCK_RETURN_STATUSES }).notNull().default('draft'),
    creditDocumentId: uuid('credit_document_id'),
    replacementReceiptId: uuid('replacement_receipt_id'),
    authorisedAt: ts('authorised_at'),
    authorisedBy: uuid('authorised_by'),
    receivedOn: date('received_on', { mode: 'string' }),
    receivedAt: ts('received_at'),
    receivedBy: uuid('received_by'),
    dispatchedOn: date('dispatched_on', { mode: 'string' }),
    dispatchedAt: ts('dispatched_at'),
    dispatchedBy: uuid('dispatched_by'),
    settledAt: ts('settled_at'),
    settledBy: uuid('settled_by'),
    closedAt: ts('closed_at'),
    cancelledAt: ts('cancelled_at'),
    cancelledBy: uuid('cancelled_by'),
    cancelReason: text('cancel_reason'),
    createdBy: uuid('created_by').notNull(),
    number: text('number'),
    numberSeq: integer('number_seq'),
    fiscalYear: text('fiscal_year'),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('stock_returns_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_returns_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('stock_returns_tenant_org_number_unique').on(t.tenantId, t.organizationId, t.number),
    unique('stock_returns_tenant_org_kind_fy_seq_unique').on(
      t.tenantId,
      t.organizationId,
      t.kind,
      t.fiscalYear,
      t.numberSeq,
    ),
    foreignKey({
      name: 'stock_returns_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_returns_party_fk',
      columns: [t.tenantId, t.partyId, t.partyKind],
      foreignColumns: [partyRoles.tenantId, partyRoles.partyId, partyRoles.role],
    }),
    foreignKey({
      name: 'stock_returns_delivery_order_fk',
      columns: [t.tenantId, t.organizationId, t.deliveryOrderId],
      foreignColumns: [deliveryOrders.tenantId, deliveryOrders.organizationId, deliveryOrders.id],
    }),
    foreignKey({
      name: 'stock_returns_purchase_order_fk',
      columns: [t.tenantId, t.organizationId, t.purchaseOrderId],
      foreignColumns: [purchaseOrders.tenantId, purchaseOrders.organizationId, purchaseOrders.id],
    }),
    foreignKey({
      name: 'stock_returns_warehouse_fk',
      columns: [t.tenantId, t.organizationId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.organizationId, warehouses.id],
    }),
    foreignKey({
      name: 'stock_returns_replacement_receipt_fk',
      columns: [t.tenantId, t.organizationId, t.replacementReceiptId],
      foreignColumns: [receipts.tenantId, receipts.organizationId, receipts.id],
    }),
    foreignKey({
      name: 'stock_returns_authorised_by_fk',
      columns: [t.tenantId, t.authorisedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'stock_returns_received_by_fk',
      columns: [t.tenantId, t.receivedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'stock_returns_dispatched_by_fk',
      columns: [t.tenantId, t.dispatchedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'stock_returns_settled_by_fk',
      columns: [t.tenantId, t.settledBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'stock_returns_cancelled_by_fk',
      columns: [t.tenantId, t.cancelledBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'stock_returns_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('stock_returns_tenant_org_kind_status_idx').on(
      t.tenantId,
      t.organizationId,
      t.kind,
      t.status,
    ),
    index('stock_returns_tenant_party_idx').on(t.tenantId, t.partyId),
    check('stock_returns_kind_check', sql`${t.kind} in ('customer', 'vendor')`),
    check('stock_returns_party_kind_check', sql`${t.partyKind} = ${t.kind}`),
    check(
      'stock_returns_source_check',
      sql`(${t.kind} = 'customer') = (${t.deliveryOrderId} IS NOT NULL) AND (${t.kind} = 'vendor') = (${t.purchaseOrderId} IS NOT NULL)`,
    ),
    check(
      'stock_returns_status_check',
      sql`(${t.kind} = 'customer' AND ${t.status} in ('draft', 'authorised', 'received', 'closed', 'cancelled')) OR (${t.kind} = 'vendor' AND ${t.status} in ('draft', 'dispatched', 'settled', 'cancelled'))`,
    ),
    check(
      'stock_returns_number_status_check',
      sql`${t.status} in ('draft', 'cancelled') OR ${t.number} IS NOT NULL`,
    ),
    check(
      'stock_returns_cancelled_check',
      sql`(${t.status} = 'cancelled') = (${t.cancelledAt} IS NOT NULL) AND (${t.status} <> 'cancelled' OR (${t.cancelReason} IS NOT NULL AND btrim(${t.cancelReason}) <> ''))`,
    ),
    check('stock_returns_reason_check', sql`btrim(${t.reason}) <> ''`),
    check(
      'stock_returns_number_tuple_check',
      sql`(${t.number} IS NULL) = (${t.numberSeq} IS NULL) AND (${t.number} IS NULL) = (${t.fiscalYear} IS NULL)`,
    ),
    check('stock_returns_number_seq_check', sql`${t.numberSeq} IS NULL OR ${t.numberSeq} >= 1`),
    check('stock_returns_version_check', sql`${t.version} >= 1`),
  ],
);

export const stockReturnLines = appSchema.table(
  'stock_return_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    stockReturnId: uuid('stock_return_id').notNull(),
    lineNo: integer('line_no').notNull(),
    deliveryOrderLineId: uuid('delivery_order_line_id'),
    receiptLineId: uuid('receipt_line_id'),
    itemId: uuid('item_id').notNull(),
    quantity: qty('quantity').notNull(),
    valueNpr: money('value_npr'),
    locationId: uuid('location_id'),
    batchId: uuid('batch_id'),
    disposition: text('disposition', { enum: STOCK_RETURN_DISPOSITIONS }),
    dispositionDocumentId: uuid('disposition_document_id'),
    dispositionAt: ts('disposition_at'),
    billedValueNpr: money('billed_value_npr'),
    unbilledValueNpr: money('unbilled_value_npr'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('stock_return_lines_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_return_lines_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('stock_return_lines_tenant_org_return_line_no_unique').on(
      t.tenantId,
      t.organizationId,
      t.stockReturnId,
      t.lineNo,
    ),
    foreignKey({
      name: 'stock_return_lines_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_return_lines_return_fk',
      columns: [t.tenantId, t.organizationId, t.stockReturnId],
      foreignColumns: [stockReturns.tenantId, stockReturns.organizationId, stockReturns.id],
    }),
    foreignKey({
      name: 'stock_return_lines_delivery_order_line_fk',
      columns: [t.tenantId, t.organizationId, t.deliveryOrderLineId],
      foreignColumns: [
        deliveryOrderLines.tenantId,
        deliveryOrderLines.organizationId,
        deliveryOrderLines.id,
      ],
    }),
    foreignKey({
      name: 'stock_return_lines_receipt_line_fk',
      columns: [t.tenantId, t.organizationId, t.receiptLineId],
      foreignColumns: [receiptLines.tenantId, receiptLines.organizationId, receiptLines.id],
    }),
    foreignKey({
      name: 'stock_return_lines_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [catalogItems.tenantId, catalogItems.id],
    }),
    foreignKey({
      name: 'stock_return_lines_location_fk',
      columns: [t.tenantId, t.organizationId, t.locationId],
      foreignColumns: [
        warehouseLocations.tenantId,
        warehouseLocations.organizationId,
        warehouseLocations.id,
      ],
    }),
    foreignKey({
      name: 'stock_return_lines_batch_fk',
      columns: [t.tenantId, t.organizationId, t.itemId, t.batchId],
      foreignColumns: [
        stockBatches.tenantId,
        stockBatches.organizationId,
        stockBatches.itemId,
        stockBatches.id,
      ],
    }),
    index('stock_return_lines_tenant_org_do_line_idx').on(
      t.tenantId,
      t.organizationId,
      t.deliveryOrderLineId,
    ),
    index('stock_return_lines_tenant_org_receipt_line_idx').on(
      t.tenantId,
      t.organizationId,
      t.receiptLineId,
    ),
    index('stock_return_lines_tenant_org_disposition_document_idx').on(
      t.tenantId,
      t.organizationId,
      t.dispositionDocumentId,
    ),
    check(
      'stock_return_lines_source_check',
      sql`(${t.deliveryOrderLineId} IS NULL) <> (${t.receiptLineId} IS NULL)`,
    ),
    check('stock_return_lines_quantity_check', sql`${t.quantity} > 0`),
    check('stock_return_lines_line_no_check', sql`${t.lineNo} >= 1`),
    check(
      'stock_return_lines_disposition_check',
      sql`${t.disposition} IS NULL OR ${t.disposition} in ('restock', 'scrap', 'return_to_vendor')`,
    ),
    check(
      'stock_return_lines_disposition_done_check',
      sql`${t.dispositionAt} IS NULL OR ${t.disposition} IS NOT NULL`,
    ),
    check(
      'stock_return_lines_split_check',
      sql`(${t.billedValueNpr} IS NULL) = (${t.unbilledValueNpr} IS NULL) AND (${t.billedValueNpr} IS NULL OR ${t.billedValueNpr} + ${t.unbilledValueNpr} = ${t.valueNpr})`,
    ),
  ],
);

export const stockReturnSerials = appSchema.table(
  'stock_return_serials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    stockReturnLineId: uuid('stock_return_line_id').notNull(),
    serialId: uuid('serial_id').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('stock_return_serials_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_return_serials_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('stock_return_serials_tenant_line_serial_unique').on(
      t.tenantId,
      t.stockReturnLineId,
      t.serialId,
    ),
    foreignKey({
      name: 'stock_return_serials_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_return_serials_line_fk',
      columns: [t.tenantId, t.organizationId, t.stockReturnLineId],
      foreignColumns: [
        stockReturnLines.tenantId,
        stockReturnLines.organizationId,
        stockReturnLines.id,
      ],
    }),
    foreignKey({
      name: 'stock_return_serials_serial_fk',
      columns: [t.tenantId, t.organizationId, t.serialId],
      foreignColumns: [stockSerials.tenantId, stockSerials.organizationId, stockSerials.id],
    }),
  ],
);
