// Delivery order tables (P7 unit S28; migration 0760). The guard trigger delivery_order_lines_guard and the view
// v_sales_order_line_delivery are SQL; the view is declared here with .existing() so the service can read it.
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { customers } from './crm.js';
import { documents } from './documents.js';
import { users } from './identity.js';
import { appSchema, organizations, parties, tenants } from './platform.js';
import { projects } from './projects.js';
import { salesOrderLines, salesOrders } from './sales.js';
import { catalogItems } from './supply-catalogue.js';
import { stockSerials } from './supply-serials.js';
import { stockBatches } from './supply-stock.js';
import { warehouseLocations, warehouses } from './supply-warehouses.js';

export const DELIVERY_ORDER_STATUSES = [
  'draft',
  'reserved',
  'dispatched',
  'delivered',
  'cancelled',
] as const;
export const DELIVERY_HOLD_STATES = [
  'advance_paid',
  'override',
  'no_advance',
  'credit_terms',
] as const;

/** The shape of PrintAddressSchema (packages/contracts/src/addresses.ts:16-21), stored as a snapshot. */
export interface DeliveryShipTo {
  line: string;
  city: string;
  country: string;
}

export const deliveryOrders = appSchema.table(
  'delivery_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    salesOrderId: uuid('sales_order_id').notNull(),
    customerPartyId: uuid('customer_party_id'),
    customerPartyKind: text('customer_party_kind').generatedAlwaysAs(sql`'customer'`),
    projectId: uuid('project_id'),
    warehouseId: uuid('warehouse_id').notNull(),
    shipTo: jsonb('ship_to').$type<DeliveryShipTo>().notNull(),
    contactName: text('contact_name'),
    contactPhone: text('contact_phone'),
    plannedOn: date('planned_on', { mode: 'string' }),
    status: text('status', { enum: DELIVERY_ORDER_STATUSES }).notNull().default('draft'),
    holdState: text('hold_state', { enum: DELIVERY_HOLD_STATES }),
    dispatchedOn: date('dispatched_on', { mode: 'string' }),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    dispatchedBy: uuid('dispatched_by'),
    carrierNote: text('carrier_note'),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    acknowledgedBy: uuid('acknowledged_by'),
    receivedByName: text('received_by_name'),
    ackDocumentId: uuid('ack_document_id'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledBy: uuid('cancelled_by'),
    cancelReason: text('cancel_reason'),
    createdBy: uuid('created_by').notNull(),
    number: text('number'),
    numberSeq: integer('number_seq'),
    fiscalYear: text('fiscal_year'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('delivery_orders_tenant_id_unique').on(t.tenantId, t.id),
    unique('delivery_orders_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('delivery_orders_tenant_org_so_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.salesOrderId,
      t.id,
    ),
    unique('delivery_orders_tenant_org_number_unique').on(t.tenantId, t.organizationId, t.number),
    unique('delivery_orders_tenant_org_fy_seq_unique').on(
      t.tenantId,
      t.organizationId,
      t.fiscalYear,
      t.numberSeq,
    ),
    index('delivery_orders_tenant_customer_party_idx').on(t.tenantId, t.customerPartyId),
    index('delivery_orders_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
    foreignKey({
      name: 'delivery_orders_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'delivery_orders_sales_order_fk',
      columns: [t.tenantId, t.organizationId, t.salesOrderId, t.customerPartyId],
      foreignColumns: [
        salesOrders.tenantId,
        salesOrders.organizationId,
        salesOrders.id,
        salesOrders.customerPartyId,
      ],
    }),
    foreignKey({
      name: 'delivery_orders_customer_party_fk',
      columns: [t.tenantId, t.customerPartyId, t.customerPartyKind],
      foreignColumns: [parties.tenantId, parties.id, parties.kind],
    }),
    foreignKey({
      name: 'delivery_orders_customer_fk',
      columns: [t.tenantId, t.customerPartyId],
      foreignColumns: [customers.tenantId, customers.id],
    }),
    foreignKey({
      name: 'delivery_orders_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'delivery_orders_warehouse_fk',
      columns: [t.tenantId, t.organizationId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.organizationId, warehouses.id],
    }),
    foreignKey({
      name: 'delivery_orders_ack_document_fk',
      columns: [t.tenantId, t.organizationId, t.ackDocumentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
    foreignKey({
      name: 'delivery_orders_dispatched_by_fk',
      columns: [t.tenantId, t.dispatchedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'delivery_orders_acknowledged_by_fk',
      columns: [t.tenantId, t.acknowledgedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'delivery_orders_cancelled_by_fk',
      columns: [t.tenantId, t.cancelledBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'delivery_orders_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('delivery_orders_customer_check', sql`${t.customerPartyId} IS NOT NULL`),
    check(
      'delivery_orders_status_check',
      sql`${t.status} in ('draft', 'reserved', 'dispatched', 'delivered', 'cancelled')`,
    ),
    check(
      'delivery_orders_hold_state_check',
      sql`${t.holdState} IS NULL OR ${t.holdState} in ('advance_paid', 'override', 'no_advance', 'credit_terms')`,
    ),
    check(
      'delivery_orders_number_status_check',
      sql`${t.status} in ('draft', 'cancelled') OR ${t.number} IS NOT NULL`,
    ),
    check(
      'delivery_orders_dispatched_check',
      sql`(${t.status} in ('dispatched', 'delivered')) = (${t.dispatchedAt} IS NOT NULL) AND (${t.dispatchedAt} IS NULL) = (${t.dispatchedBy} IS NULL) AND (${t.dispatchedAt} IS NULL) = (${t.dispatchedOn} IS NULL)`,
    ),
    check(
      'delivery_orders_delivered_check',
      sql`(${t.status} = 'delivered') = (${t.acknowledgedAt} IS NOT NULL)`,
    ),
    check(
      'delivery_orders_cancelled_check',
      sql`(${t.status} = 'cancelled') = (${t.cancelledAt} IS NOT NULL) AND (${t.status} <> 'cancelled' OR (${t.cancelReason} IS NOT NULL AND btrim(${t.cancelReason}) <> ''))`,
    ),
    check(
      'delivery_orders_number_tuple_check',
      sql`(${t.number} IS NULL) = (${t.numberSeq} IS NULL) AND (${t.number} IS NULL) = (${t.fiscalYear} IS NULL)`,
    ),
    check('delivery_orders_number_seq_check', sql`${t.numberSeq} IS NULL OR ${t.numberSeq} >= 1`),
    check('delivery_orders_version_check', sql`${t.version} >= 1`),
  ],
);

export const deliveryOrderLines = appSchema.table(
  'delivery_order_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    deliveryOrderId: uuid('delivery_order_id').notNull(),
    salesOrderId: uuid('sales_order_id').notNull(),
    lineNo: integer('line_no').notNull(),
    salesOrderLineId: uuid('sales_order_line_id').notNull(),
    itemId: uuid('item_id').notNull(),
    quantity: numeric('quantity', { precision: 18, scale: 4 }).notNull(),
    locationId: uuid('location_id'),
    batchId: uuid('batch_id'),
    costNpr: numeric('cost_npr', { precision: 18, scale: 2 }),
    warrantyMonths: integer('warranty_months'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('delivery_order_lines_tenant_id_unique').on(t.tenantId, t.id),
    unique('delivery_order_lines_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('delivery_order_lines_tenant_org_do_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.deliveryOrderId,
      t.id,
    ),
    unique('delivery_order_lines_tenant_org_do_line_no_unique').on(
      t.tenantId,
      t.organizationId,
      t.deliveryOrderId,
      t.lineNo,
    ),
    index('delivery_order_lines_tenant_org_so_line_idx').on(
      t.tenantId,
      t.organizationId,
      t.salesOrderLineId,
    ),
    foreignKey({
      name: 'delivery_order_lines_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'delivery_order_lines_delivery_order_fk',
      columns: [t.tenantId, t.organizationId, t.salesOrderId, t.deliveryOrderId],
      foreignColumns: [
        deliveryOrders.tenantId,
        deliveryOrders.organizationId,
        deliveryOrders.salesOrderId,
        deliveryOrders.id,
      ],
    }),
    foreignKey({
      name: 'delivery_order_lines_sales_order_line_fk',
      columns: [t.tenantId, t.organizationId, t.salesOrderId, t.salesOrderLineId],
      foreignColumns: [
        salesOrderLines.tenantId,
        salesOrderLines.organizationId,
        salesOrderLines.salesOrderId,
        salesOrderLines.id,
      ],
    }),
    foreignKey({
      name: 'delivery_order_lines_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [catalogItems.tenantId, catalogItems.id],
    }),
    foreignKey({
      name: 'delivery_order_lines_location_fk',
      columns: [t.tenantId, t.organizationId, t.locationId],
      foreignColumns: [
        warehouseLocations.tenantId,
        warehouseLocations.organizationId,
        warehouseLocations.id,
      ],
    }),
    foreignKey({
      name: 'delivery_order_lines_batch_fk',
      columns: [t.tenantId, t.organizationId, t.itemId, t.batchId],
      foreignColumns: [
        stockBatches.tenantId,
        stockBatches.organizationId,
        stockBatches.itemId,
        stockBatches.id,
      ],
    }),
    check('delivery_order_lines_quantity_check', sql`${t.quantity} > 0`),
    check('delivery_order_lines_line_no_check', sql`${t.lineNo} >= 1`),
    check('delivery_order_lines_cost_check', sql`${t.costNpr} IS NULL OR ${t.costNpr} >= 0`),
  ],
);

export const deliveryOrderSerials = appSchema.table(
  'delivery_order_serials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    deliveryOrderLineId: uuid('delivery_order_line_id').notNull(),
    serialId: uuid('serial_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('delivery_order_serials_tenant_id_unique').on(t.tenantId, t.id),
    unique('delivery_order_serials_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('delivery_order_serials_tenant_line_serial_unique').on(
      t.tenantId,
      t.deliveryOrderLineId,
      t.serialId,
    ),
    foreignKey({
      name: 'delivery_order_serials_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'delivery_order_serials_line_fk',
      columns: [t.tenantId, t.organizationId, t.deliveryOrderLineId],
      foreignColumns: [
        deliveryOrderLines.tenantId,
        deliveryOrderLines.organizationId,
        deliveryOrderLines.id,
      ],
    }),
    foreignKey({
      name: 'delivery_order_serials_serial_fk',
      columns: [t.tenantId, t.organizationId, t.serialId],
      foreignColumns: [stockSerials.tenantId, stockSerials.organizationId, stockSerials.id],
    }),
  ],
);

/** Per sales order line: ordered, planned (draft or reserved), dispatched (dispatched or delivered); returned is 0 until S34. */
export const vSalesOrderLineDelivery = appSchema
  .view('v_sales_order_line_delivery', {
    tenantId: uuid('tenant_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    salesOrderId: uuid('sales_order_id').notNull(),
    salesOrderLineId: uuid('sales_order_line_id').notNull(),
    orderedQuantity: numeric('ordered_quantity', { precision: 18, scale: 4 }).notNull(),
    plannedQuantity: numeric('planned_quantity', { precision: 18, scale: 4 }).notNull(),
    dispatchedQuantity: numeric('dispatched_quantity', { precision: 18, scale: 4 }).notNull(),
    returnedQuantity: numeric('returned_quantity', { precision: 18, scale: 4 }).notNull(),
  })
  .existing();
