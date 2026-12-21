// Serial register tables (P7 unit S24; migration 0750). stock_serials is updated only by SerialRegisterService;
// stock_serial_events and stock_movement_serials are append-only.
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
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { users } from './identity.js';
import { appSchema, organizations, partyRoles, tenants } from './platform.js';
import { receiptLines } from './procurement-orders.js';
import { projects } from './projects.js';
import { salesOrders } from './sales.js';
import { catalogItems } from './supply-catalogue.js';
import { deliveryOrderLines } from './supply-deliveries.js';
import { stockBatches, stockMovements } from './supply-stock.js';
import { warehouseLocations } from './supply-warehouses.js';
import { vendors } from './vendors.js';

export const STOCK_SERIAL_STATUSES = [
  'in_stock',
  'reserved',
  'delivered',
  'issued',
  'quarantine',
  'scrapped',
  'returned_to_vendor',
  'removed',
] as const;
export const STOCK_SERIAL_DOCUMENT_TYPES = [
  'receipt',
  'delivery_order',
  'stock_issue',
  'stock_transfer',
  'stock_return',
  'stock_adjustment',
] as const;

export const stockSerials = appSchema.table(
  'stock_serials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    itemId: uuid('item_id').notNull(),
    serialNo: text('serial_no').notNull(),
    status: text('status', { enum: STOCK_SERIAL_STATUSES }).notNull(),
    warehouseId: uuid('warehouse_id'),
    locationId: uuid('location_id'),
    batchId: uuid('batch_id'),
    costNpr: numeric('cost_npr', { precision: 18, scale: 2 }).notNull(),
    receiptLineId: uuid('receipt_line_id'),
    vendorId: uuid('vendor_id'),
    vendorWarrantyUntil: date('vendor_warranty_until', { mode: 'string' }),
    customerPartyId: uuid('customer_party_id'),
    customerPartyKind: text('customer_party_kind').generatedAlwaysAs(sql`'customer'`),
    salesOrderId: uuid('sales_order_id'),
    projectId: uuid('project_id'),
    deliveryOrderLineId: uuid('delivery_order_line_id'),
    customerWarrantyUntil: date('customer_warranty_until', { mode: 'string' }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_serials_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_serials_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    uniqueIndex('stock_serials_tenant_org_item_serial_unique').on(
      t.tenantId,
      t.organizationId,
      t.itemId,
      sql`lower(${t.serialNo})`,
    ),
    index('stock_serials_tenant_customer_party_idx').on(t.tenantId, t.customerPartyId),
    index('stock_serials_tenant_org_status_idx').on(
      t.tenantId,
      t.organizationId,
      t.itemId,
      t.status,
    ),
    index('stock_serials_tenant_org_location_idx').on(t.tenantId, t.organizationId, t.locationId),
    foreignKey({
      name: 'stock_serials_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_serials_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [catalogItems.tenantId, catalogItems.id],
    }),
    foreignKey({
      name: 'stock_serials_location_fk',
      columns: [t.tenantId, t.organizationId, t.warehouseId, t.locationId],
      foreignColumns: [
        warehouseLocations.tenantId,
        warehouseLocations.organizationId,
        warehouseLocations.warehouseId,
        warehouseLocations.id,
      ],
    }),
    foreignKey({
      name: 'stock_serials_batch_fk',
      columns: [t.tenantId, t.organizationId, t.itemId, t.batchId],
      foreignColumns: [
        stockBatches.tenantId,
        stockBatches.organizationId,
        stockBatches.itemId,
        stockBatches.id,
      ],
    }),
    foreignKey({
      name: 'stock_serials_receipt_line_fk',
      columns: [t.tenantId, t.organizationId, t.receiptLineId],
      foreignColumns: [receiptLines.tenantId, receiptLines.organizationId, receiptLines.id],
    }),
    foreignKey({
      name: 'stock_serials_vendor_fk',
      columns: [t.tenantId, t.vendorId],
      foreignColumns: [vendors.tenantId, vendors.id],
    }),
    foreignKey({
      name: 'stock_serials_customer_party_fk',
      columns: [t.tenantId, t.customerPartyId, t.customerPartyKind],
      foreignColumns: [partyRoles.tenantId, partyRoles.partyId, partyRoles.role],
    }),
    foreignKey({
      name: 'stock_serials_sales_order_fk',
      columns: [t.tenantId, t.organizationId, t.salesOrderId],
      foreignColumns: [salesOrders.tenantId, salesOrders.organizationId, salesOrders.id],
    }),
    foreignKey({
      name: 'stock_serials_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    check(
      'stock_serials_status_check',
      sql`${t.status} in ('in_stock', 'reserved', 'delivered', 'issued', 'quarantine', 'scrapped', 'returned_to_vendor', 'removed')`,
    ),
    check(
      'stock_serials_location_check',
      sql`((${t.status} in ('in_stock', 'reserved', 'quarantine')) = (${t.locationId} IS NOT NULL)) AND ((${t.warehouseId} IS NULL) = (${t.locationId} IS NULL))`,
    ),
    check('stock_serials_cost_check', sql`${t.costNpr} >= 0`),
    check(
      'stock_serials_serial_no_check',
      sql`${t.serialNo} = btrim(${t.serialNo}) AND length(${t.serialNo}) BETWEEN 1 AND 100`,
    ),
    check('stock_serials_version_check', sql`${t.version} >= 1`),
    foreignKey({
      name: 'stock_serials_delivery_order_line_fk',
      columns: [t.tenantId, t.organizationId, t.deliveryOrderLineId],
      foreignColumns: [
        deliveryOrderLines.tenantId,
        deliveryOrderLines.organizationId,
        deliveryOrderLines.id,
      ],
    }),
  ],
);

export const stockSerialEvents = appSchema.table(
  'stock_serial_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    serialId: uuid('serial_id').notNull(),
    fromStatus: text('from_status', { enum: STOCK_SERIAL_STATUSES }),
    toStatus: text('to_status', { enum: STOCK_SERIAL_STATUSES }).notNull(),
    movementId: uuid('movement_id'),
    documentType: text('document_type', { enum: STOCK_SERIAL_DOCUMENT_TYPES }).notNull(),
    documentId: uuid('document_id').notNull(),
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
    changedBy: uuid('changed_by').notNull(),
  },
  (t) => [
    unique('stock_serial_events_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_serial_events_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    index('stock_serial_events_tenant_org_serial_idx').on(
      t.tenantId,
      t.organizationId,
      t.serialId,
      t.changedAt,
    ),
    foreignKey({
      name: 'stock_serial_events_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_serial_events_serial_fk',
      columns: [t.tenantId, t.organizationId, t.serialId],
      foreignColumns: [stockSerials.tenantId, stockSerials.organizationId, stockSerials.id],
    }),
    foreignKey({
      name: 'stock_serial_events_movement_fk',
      columns: [t.tenantId, t.organizationId, t.movementId],
      foreignColumns: [stockMovements.tenantId, stockMovements.organizationId, stockMovements.id],
    }),
    foreignKey({
      name: 'stock_serial_events_changed_by_fk',
      columns: [t.tenantId, t.changedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'stock_serial_events_from_status_check',
      sql`${t.fromStatus} IS NULL OR ${t.fromStatus} in ('in_stock', 'reserved', 'delivered', 'issued', 'quarantine', 'scrapped', 'returned_to_vendor', 'removed')`,
    ),
    check(
      'stock_serial_events_to_status_check',
      sql`${t.toStatus} in ('in_stock', 'reserved', 'delivered', 'issued', 'quarantine', 'scrapped', 'returned_to_vendor', 'removed')`,
    ),
    check(
      'stock_serial_events_document_type_check',
      sql`${t.documentType} in ('receipt', 'delivery_order', 'stock_issue', 'stock_transfer', 'stock_return', 'stock_adjustment')`,
    ),
  ],
);

export const stockMovementSerials = appSchema.table(
  'stock_movement_serials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    movementId: uuid('movement_id').notNull(),
    serialId: uuid('serial_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_movement_serials_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_movement_serials_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('stock_movement_serials_tenant_movement_serial_unique').on(
      t.tenantId,
      t.movementId,
      t.serialId,
    ),
    index('stock_movement_serials_tenant_org_serial_idx').on(
      t.tenantId,
      t.organizationId,
      t.serialId,
    ),
    foreignKey({
      name: 'stock_movement_serials_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_movement_serials_movement_fk',
      columns: [t.tenantId, t.organizationId, t.movementId],
      foreignColumns: [stockMovements.tenantId, stockMovements.organizationId, stockMovements.id],
    }),
    foreignKey({
      name: 'stock_movement_serials_serial_fk',
      columns: [t.tenantId, t.organizationId, t.serialId],
      foreignColumns: [stockSerials.tenantId, stockSerials.organizationId, stockSerials.id],
    }),
  ],
);
