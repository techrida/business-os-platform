// Stock transfer tables (P7 unit S31; migration 0770). Written by StockTransfersService only; stock itself moves
// through StockLedgerService.move.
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
import { appSchema, organizations, tenants } from './platform.js';
import { catalogItems } from './supply-catalogue.js';
import { stockSerials } from './supply-serials.js';
import { stockBatches } from './supply-stock.js';
import { warehouseLocations, warehouses } from './supply-warehouses.js';

export const STOCK_TRANSFER_STATUSES = ['draft', 'dispatched', 'received', 'cancelled'] as const;

export const stockTransfers = appSchema.table(
  'stock_transfers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    fromWarehouseId: uuid('from_warehouse_id').notNull(),
    toWarehouseId: uuid('to_warehouse_id').notNull(),
    status: text('status', { enum: STOCK_TRANSFER_STATUSES }).notNull().default('draft'),
    note: text('note'),
    dispatchedOn: date('dispatched_on', { mode: 'string' }),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    dispatchedBy: uuid('dispatched_by'),
    receivedOn: date('received_on', { mode: 'string' }),
    receivedAt: timestamp('received_at', { withTimezone: true }),
    receivedBy: uuid('received_by'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    createdBy: uuid('created_by').notNull(),
    number: text('number'),
    numberSeq: integer('number_seq'),
    fiscalYear: text('fiscal_year'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_transfers_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_transfers_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('stock_transfers_tenant_org_number_unique').on(t.tenantId, t.organizationId, t.number),
    unique('stock_transfers_tenant_org_fy_seq_unique').on(
      t.tenantId,
      t.organizationId,
      t.fiscalYear,
      t.numberSeq,
    ),
    index('stock_transfers_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
    foreignKey({
      name: 'stock_transfers_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_transfers_from_warehouse_fk',
      columns: [t.tenantId, t.organizationId, t.fromWarehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.organizationId, warehouses.id],
    }),
    foreignKey({
      name: 'stock_transfers_to_warehouse_fk',
      columns: [t.tenantId, t.organizationId, t.toWarehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.organizationId, warehouses.id],
    }),
    foreignKey({
      name: 'stock_transfers_dispatched_by_fk',
      columns: [t.tenantId, t.dispatchedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'stock_transfers_received_by_fk',
      columns: [t.tenantId, t.receivedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'stock_transfers_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'stock_transfers_status_check',
      sql`${t.status} in ('draft', 'dispatched', 'received', 'cancelled')`,
    ),
    check(
      'stock_transfers_number_status_check',
      sql`${t.status} in ('draft', 'cancelled') OR ${t.number} IS NOT NULL`,
    ),
    check(
      'stock_transfers_dispatched_check',
      sql`(${t.status} in ('dispatched', 'received')) = (${t.dispatchedAt} IS NOT NULL) AND (${t.dispatchedAt} IS NULL) = (${t.dispatchedOn} IS NULL) AND (${t.dispatchedAt} IS NULL) = (${t.dispatchedBy} IS NULL)`,
    ),
    check(
      'stock_transfers_received_check',
      sql`(${t.status} = 'received') = (${t.receivedAt} IS NOT NULL) AND (${t.receivedAt} IS NULL) = (${t.receivedOn} IS NULL) AND (${t.receivedAt} IS NULL) = (${t.receivedBy} IS NULL)`,
    ),
    check(
      'stock_transfers_cancelled_check',
      sql`(${t.status} = 'cancelled') = (${t.cancelledAt} IS NOT NULL)`,
    ),
    check(
      'stock_transfers_dates_check',
      sql`${t.receivedOn} IS NULL OR ${t.receivedOn} >= ${t.dispatchedOn}`,
    ),
    check(
      'stock_transfers_number_tuple_check',
      sql`(${t.number} IS NULL) = (${t.numberSeq} IS NULL) AND (${t.number} IS NULL) = (${t.fiscalYear} IS NULL)`,
    ),
    check('stock_transfers_number_seq_check', sql`${t.numberSeq} IS NULL OR ${t.numberSeq} >= 1`),
    check('stock_transfers_version_check', sql`${t.version} >= 1`),
  ],
);

export const stockTransferLines = appSchema.table(
  'stock_transfer_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    stockTransferId: uuid('stock_transfer_id').notNull(),
    lineNo: integer('line_no').notNull(),
    itemId: uuid('item_id').notNull(),
    fromLocationId: uuid('from_location_id').notNull(),
    toLocationId: uuid('to_location_id'),
    batchId: uuid('batch_id'),
    quantity: numeric('quantity', { precision: 18, scale: 4 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_transfer_lines_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_transfer_lines_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('stock_transfer_lines_tenant_org_transfer_line_no_unique').on(
      t.tenantId,
      t.organizationId,
      t.stockTransferId,
      t.lineNo,
    ),
    foreignKey({
      name: 'stock_transfer_lines_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_transfer_lines_transfer_fk',
      columns: [t.tenantId, t.organizationId, t.stockTransferId],
      foreignColumns: [stockTransfers.tenantId, stockTransfers.organizationId, stockTransfers.id],
    }),
    foreignKey({
      name: 'stock_transfer_lines_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [catalogItems.tenantId, catalogItems.id],
    }),
    foreignKey({
      name: 'stock_transfer_lines_from_location_fk',
      columns: [t.tenantId, t.organizationId, t.fromLocationId],
      foreignColumns: [
        warehouseLocations.tenantId,
        warehouseLocations.organizationId,
        warehouseLocations.id,
      ],
    }),
    foreignKey({
      name: 'stock_transfer_lines_to_location_fk',
      columns: [t.tenantId, t.organizationId, t.toLocationId],
      foreignColumns: [
        warehouseLocations.tenantId,
        warehouseLocations.organizationId,
        warehouseLocations.id,
      ],
    }),
    foreignKey({
      name: 'stock_transfer_lines_batch_fk',
      columns: [t.tenantId, t.organizationId, t.itemId, t.batchId],
      foreignColumns: [
        stockBatches.tenantId,
        stockBatches.organizationId,
        stockBatches.itemId,
        stockBatches.id,
      ],
    }),
    check('stock_transfer_lines_quantity_check', sql`${t.quantity} > 0`),
    check(
      'stock_transfer_lines_location_check',
      sql`${t.toLocationId} IS NULL OR ${t.toLocationId} <> ${t.fromLocationId}`,
    ),
  ],
);

export const stockTransferSerials = appSchema.table(
  'stock_transfer_serials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    stockTransferLineId: uuid('stock_transfer_line_id').notNull(),
    serialId: uuid('serial_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_transfer_serials_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_transfer_serials_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('stock_transfer_serials_tenant_line_serial_unique').on(
      t.tenantId,
      t.stockTransferLineId,
      t.serialId,
    ),
    foreignKey({
      name: 'stock_transfer_serials_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_transfer_serials_line_fk',
      columns: [t.tenantId, t.organizationId, t.stockTransferLineId],
      foreignColumns: [
        stockTransferLines.tenantId,
        stockTransferLines.organizationId,
        stockTransferLines.id,
      ],
    }),
    foreignKey({
      name: 'stock_transfer_serials_serial_fk',
      columns: [t.tenantId, t.organizationId, t.serialId],
      foreignColumns: [stockSerials.tenantId, stockSerials.organizationId, stockSerials.id],
    }),
  ],
);
