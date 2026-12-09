// Stock ledger tables (P7 unit S22; migrations 0735 and 0736). stock_movements is append-only and written only by
// StockLedgerService. stock_balances and stock_item_costs are written only by the database triggers of 0736.
import { sql } from 'drizzle-orm';
import {
  bigint,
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
import { appSchema, organizations, tenants } from './platform.js';
import { catalogItems } from './supply-catalogue.js';
import { warehouseLocations, warehouses } from './supply-warehouses.js';
import { vendors } from './vendors.js';

const money = (name: string) => numeric(name, { precision: 18, scale: 2 });
const quantity = (name: string) => numeric(name, { precision: 18, scale: 4 });

export const STOCK_MOVEMENT_TYPES = [
  'receipt',
  'receipt_reversal',
  'delivery',
  'customer_return',
  'vendor_return',
  'issue',
  'issue_reversal',
  'transfer_out',
  'transfer_in',
  'adjustment_in',
  'adjustment_out',
  'revaluation',
] as const;
export const STOCK_MOVEMENT_SOURCE_TYPES = [
  'receipt',
  'delivery_order',
  'stock_issue',
  'stock_transfer',
  'stock_return',
  'stock_adjustment',
  'vendor_bill',
] as const;
export const STOCK_RESERVATION_SOURCE_TYPES = ['delivery_order'] as const;

/** Batches of batch-tracked items (0735). */
export const stockBatches = appSchema.table(
  'stock_batches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    itemId: uuid('item_id').notNull(),
    batchNo: text('batch_no').notNull(),
    expiryOn: date('expiry_on', { mode: 'string' }),
    manufacturedOn: date('manufactured_on', { mode: 'string' }),
    vendorId: uuid('vendor_id'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_batches_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_batches_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('stock_batches_tenant_org_item_batch_unique').on(
      t.tenantId,
      t.organizationId,
      t.itemId,
      t.batchNo,
    ),
    unique('stock_batches_tenant_org_item_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.itemId,
      t.id,
    ),
    foreignKey({
      name: 'stock_batches_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_batches_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [catalogItems.tenantId, catalogItems.id],
    }),
    foreignKey({
      name: 'stock_batches_vendor_fk',
      columns: [t.tenantId, t.vendorId],
      foreignColumns: [vendors.tenantId, vendors.id],
    }),
    check(
      'stock_batches_batch_no_check',
      sql`${t.batchNo} = btrim(${t.batchNo}) AND length(${t.batchNo}) BETWEEN 1 AND 100`,
    ),
    check('stock_batches_version_check', sql`${t.version} >= 1`),
  ],
);

/** The stock ledger (0735): one append-only row per movement; signed quantity and signed NPR value. */
export const stockMovements = appSchema.table(
  'stock_movements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    movementSeq: bigint('movement_seq', { mode: 'number' }).notNull().generatedAlwaysAsIdentity(),
    itemId: uuid('item_id').notNull(),
    warehouseId: uuid('warehouse_id'),
    locationId: uuid('location_id'),
    batchId: uuid('batch_id'),
    movementType: text('movement_type', { enum: STOCK_MOVEMENT_TYPES }).notNull(),
    quantity: quantity('quantity').notNull(),
    valueNpr: money('value_npr').notNull(),
    occurredOn: date('occurred_on', { mode: 'string' }).notNull(),
    sourceType: text('source_type', { enum: STOCK_MOVEMENT_SOURCE_TYPES }).notNull(),
    sourceId: uuid('source_id').notNull(),
    sourceLineId: uuid('source_line_id').notNull(),
    reversesMovementId: uuid('reverses_movement_id'),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_movements_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_movements_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('stock_movements_tenant_seq_unique').on(t.tenantId, t.movementSeq),
    unique('stock_movements_tenant_org_source_unique')
      .on(
        t.tenantId,
        t.organizationId,
        t.sourceType,
        t.sourceLineId,
        t.movementType,
        t.locationId,
        t.batchId,
        t.reversesMovementId,
      )
      .nullsNotDistinct(),
    index('stock_movements_tenant_org_item_seq_idx').on(
      t.tenantId,
      t.organizationId,
      t.itemId,
      t.movementSeq,
    ),
    index('stock_movements_tenant_org_source_idx').on(
      t.tenantId,
      t.organizationId,
      t.sourceType,
      t.sourceId,
    ),
    index('stock_movements_tenant_org_occurred_idx').on(t.tenantId, t.organizationId, t.occurredOn),
    index('stock_movements_tenant_org_location_item_idx').on(
      t.tenantId,
      t.organizationId,
      t.locationId,
      t.itemId,
    ),
    foreignKey({
      name: 'stock_movements_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_movements_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [catalogItems.tenantId, catalogItems.id],
    }),
    foreignKey({
      name: 'stock_movements_warehouse_fk',
      columns: [t.tenantId, t.organizationId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.organizationId, warehouses.id],
    }),
    foreignKey({
      name: 'stock_movements_location_fk',
      columns: [t.tenantId, t.organizationId, t.warehouseId, t.locationId],
      foreignColumns: [
        warehouseLocations.tenantId,
        warehouseLocations.organizationId,
        warehouseLocations.warehouseId,
        warehouseLocations.id,
      ],
    }),
    foreignKey({
      name: 'stock_movements_batch_fk',
      columns: [t.tenantId, t.organizationId, t.itemId, t.batchId],
      foreignColumns: [
        stockBatches.tenantId,
        stockBatches.organizationId,
        stockBatches.itemId,
        stockBatches.id,
      ],
    }),
    foreignKey({
      name: 'stock_movements_reverses_fk',
      columns: [t.tenantId, t.organizationId, t.reversesMovementId],
      foreignColumns: [t.tenantId, t.organizationId, t.id],
    }),
    foreignKey({
      name: 'stock_movements_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'stock_movements_movement_type_check',
      sql`${t.movementType} in ('receipt', 'receipt_reversal', 'delivery', 'customer_return', 'vendor_return', 'issue', 'issue_reversal', 'transfer_out', 'transfer_in', 'adjustment_in', 'adjustment_out', 'revaluation')`,
    ),
    check(
      'stock_movements_source_type_check',
      sql`${t.sourceType} in ('receipt', 'delivery_order', 'stock_issue', 'stock_transfer', 'stock_return', 'stock_adjustment', 'vendor_bill')`,
    ),
    check(
      'stock_movements_place_check',
      sql`((${t.movementType} = 'revaluation') = (${t.warehouseId} IS NULL)) AND ((${t.warehouseId} IS NULL) = (${t.locationId} IS NULL))`,
    ),
    check(
      'stock_movements_quantity_check',
      sql`(${t.movementType} = 'revaluation') = (${t.quantity} = 0)`,
    ),
    check(
      'stock_movements_sign_check',
      sql`(${t.movementType} NOT IN ('receipt', 'customer_return', 'issue_reversal', 'transfer_in', 'adjustment_in') OR ${t.quantity} > 0) AND (${t.movementType} NOT IN ('receipt_reversal', 'delivery', 'vendor_return', 'issue', 'transfer_out', 'adjustment_out') OR ${t.quantity} < 0)`,
    ),
    check(
      'stock_movements_value_sign_check',
      sql`${t.quantity} = 0 OR ${t.valueNpr} = 0 OR sign(${t.valueNpr}) = sign(${t.quantity})`,
    ),
    check(
      'stock_movements_transfer_value_check',
      sql`${t.movementType} NOT IN ('transfer_out', 'transfer_in') OR ${t.valueNpr} = 0`,
    ),
  ],
);

/** On hand and reserved per item, location and batch (0736). Written only by the database triggers. */
export const stockBalances = appSchema.table(
  'stock_balances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    itemId: uuid('item_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    locationId: uuid('location_id').notNull(),
    batchId: uuid('batch_id'),
    quantity: quantity('quantity').notNull().default('0'),
    reserved: quantity('reserved').notNull().default('0'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_balances_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_balances_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('stock_balances_tenant_org_item_location_batch_unique')
      .on(t.tenantId, t.organizationId, t.itemId, t.locationId, t.batchId)
      .nullsNotDistinct(),
    index('stock_balances_tenant_org_warehouse_item_idx').on(
      t.tenantId,
      t.organizationId,
      t.warehouseId,
      t.itemId,
    ),
    foreignKey({
      name: 'stock_balances_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_balances_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [catalogItems.tenantId, catalogItems.id],
    }),
    foreignKey({
      name: 'stock_balances_location_fk',
      columns: [t.tenantId, t.organizationId, t.warehouseId, t.locationId],
      foreignColumns: [
        warehouseLocations.tenantId,
        warehouseLocations.organizationId,
        warehouseLocations.warehouseId,
        warehouseLocations.id,
      ],
    }),
    foreignKey({
      name: 'stock_balances_batch_fk',
      columns: [t.tenantId, t.organizationId, t.itemId, t.batchId],
      foreignColumns: [
        stockBatches.tenantId,
        stockBatches.organizationId,
        stockBatches.itemId,
        stockBatches.id,
      ],
    }),
    check('stock_balances_quantity_check', sql`${t.quantity} >= 0`),
    check(
      'stock_balances_reserved_check',
      sql`${t.reserved} >= 0 AND ${t.reserved} <= ${t.quantity}`,
    ),
  ],
);

/** The cost pool: one row per entity and stock item (0736). Written only by the database trigger. */
export const stockItemCosts = appSchema.table(
  'stock_item_costs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    itemId: uuid('item_id').notNull(),
    quantity: quantity('quantity').notNull().default('0'),
    valueNpr: money('value_npr').notNull().default('0'),
    lastMovementSeq: bigint('last_movement_seq', { mode: 'number' }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_item_costs_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_item_costs_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('stock_item_costs_tenant_org_item_unique').on(t.tenantId, t.organizationId, t.itemId),
    foreignKey({
      name: 'stock_item_costs_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_item_costs_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [catalogItems.tenantId, catalogItems.id],
    }),
    check('stock_item_costs_quantity_check', sql`${t.quantity} >= 0`),
    check('stock_item_costs_value_check', sql`${t.valueNpr} >= 0`),
    check('stock_item_costs_empty_check', sql`${t.quantity} <> 0 OR ${t.valueNpr} = 0`),
  ],
);

/** Stock held for a document line (0736). Never deleted; released once by setting released_at. */
export const stockReservations = appSchema.table(
  'stock_reservations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    sourceType: text('source_type', { enum: STOCK_RESERVATION_SOURCE_TYPES }).notNull(),
    sourceId: uuid('source_id').notNull(),
    sourceLineId: uuid('source_line_id').notNull(),
    itemId: uuid('item_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    locationId: uuid('location_id').notNull(),
    batchId: uuid('batch_id'),
    quantity: quantity('quantity').notNull(),
    reservedBy: uuid('reserved_by').notNull(),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_reservations_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_reservations_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    uniqueIndex('stock_reservations_tenant_org_source_line_open_unique')
      .on(t.tenantId, t.organizationId, t.sourceType, t.sourceLineId)
      .where(sql`${t.releasedAt} IS NULL`),
    foreignKey({
      name: 'stock_reservations_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_reservations_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [catalogItems.tenantId, catalogItems.id],
    }),
    foreignKey({
      name: 'stock_reservations_location_fk',
      columns: [t.tenantId, t.organizationId, t.warehouseId, t.locationId],
      foreignColumns: [
        warehouseLocations.tenantId,
        warehouseLocations.organizationId,
        warehouseLocations.warehouseId,
        warehouseLocations.id,
      ],
    }),
    foreignKey({
      name: 'stock_reservations_batch_fk',
      columns: [t.tenantId, t.organizationId, t.itemId, t.batchId],
      foreignColumns: [
        stockBatches.tenantId,
        stockBatches.organizationId,
        stockBatches.itemId,
        stockBatches.id,
      ],
    }),
    foreignKey({
      name: 'stock_reservations_reserved_by_fk',
      columns: [t.tenantId, t.reservedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('stock_reservations_source_type_check', sql`${t.sourceType} in ('delivery_order')`),
    check('stock_reservations_quantity_check', sql`${t.quantity} > 0`),
  ],
);
