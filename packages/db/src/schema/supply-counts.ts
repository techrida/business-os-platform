// Supply tables of this area (P7). Filled by the Supply unit that creates them.
// Supply tables of unit S33: stock counts, their lines and serial numbers (migration 0795).
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';
import { stockAdjustments } from './supply-adjustments.js';
import { catalogItems } from './supply-catalogue.js';
import { stockSerials } from './supply-serials.js';
import { stockBatches } from './supply-stock.js';
import { warehouseLocations, warehouses } from './supply-warehouses.js';

export const STOCK_COUNT_STATUSES = [
  'draft',
  'counting',
  'submitted',
  'adjusting',
  'closed',
  'cancelled',
] as const;
export const STOCK_COUNT_SCOPE_KINDS = ['all', 'locations', 'categories'] as const;
export const STOCK_COUNT_SERIAL_MATCH_STATUSES = [
  'pending',
  'matched',
  'missing',
  'unexpected',
] as const;

export type StockCountScopeValue =
  | { kind: 'all' }
  | { kind: 'locations'; locationIds: string[] }
  | { kind: 'categories'; categoryIds: string[] };

/** A stock count (0795). Numbered at start from series CNT; system quantities are frozen at submit. */
export const stockCounts = appSchema.table(
  'stock_counts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    scope: jsonb('scope').$type<StockCountScopeValue>().notNull(),
    blind: boolean('blind').notNull().default(true),
    status: text('status', { enum: STOCK_COUNT_STATUSES }).notNull().default('draft'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    startedBy: uuid('started_by'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    submittedBy: uuid('submitted_by'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewedBy: uuid('reviewed_by'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    adjustmentId: uuid('adjustment_id'),
    createdBy: uuid('created_by').notNull(),
    number: text('number'),
    numberSeq: integer('number_seq'),
    fiscalYear: text('fiscal_year'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_counts_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_counts_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('stock_counts_tenant_org_number_unique').on(t.tenantId, t.organizationId, t.number),
    unique('stock_counts_tenant_org_fy_seq_unique').on(
      t.tenantId,
      t.organizationId,
      t.fiscalYear,
      t.numberSeq,
    ),
    unique('stock_counts_tenant_org_adjustment_unique').on(
      t.tenantId,
      t.organizationId,
      t.adjustmentId,
    ),
    foreignKey({
      name: 'stock_counts_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_counts_warehouse_fk',
      columns: [t.tenantId, t.organizationId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.organizationId, warehouses.id],
    }),
    foreignKey({
      name: 'stock_counts_adjustment_fk',
      columns: [t.tenantId, t.organizationId, t.adjustmentId],
      foreignColumns: [
        stockAdjustments.tenantId,
        stockAdjustments.organizationId,
        stockAdjustments.id,
      ],
    }),
    foreignKey({
      name: 'stock_counts_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'stock_counts_started_by_fk',
      columns: [t.tenantId, t.startedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'stock_counts_submitted_by_fk',
      columns: [t.tenantId, t.submittedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'stock_counts_reviewed_by_fk',
      columns: [t.tenantId, t.reviewedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'stock_counts_scope_check',
      sql`${t.scope} ->> 'kind' in ('all', 'locations', 'categories')`,
    ),
    check(
      'stock_counts_status_check',
      sql`${t.status} in ('draft', 'counting', 'submitted', 'adjusting', 'closed', 'cancelled')`,
    ),
    check(
      'stock_counts_number_status_check',
      sql`${t.status} in ('draft', 'cancelled') OR ${t.number} IS NOT NULL`,
    ),
    check(
      'stock_counts_adjusting_check',
      sql`${t.status} <> 'adjusting' OR ${t.adjustmentId} IS NOT NULL`,
    ),
    check(
      'stock_counts_cancelled_check',
      sql`(${t.status} = 'cancelled') = (${t.cancelledAt} IS NOT NULL)`,
    ),
    check('stock_counts_closed_check', sql`(${t.status} = 'closed') = (${t.closedAt} IS NOT NULL)`),
    check(
      'stock_counts_number_tuple_check',
      sql`((${t.number} IS NULL) = (${t.numberSeq} IS NULL)) AND ((${t.number} IS NULL) = (${t.fiscalYear} IS NULL))`,
    ),
    check('stock_counts_number_seq_check', sql`${t.numberSeq} IS NULL OR ${t.numberSeq} >= 1`),
    check('stock_counts_version_check', sql`${t.version} >= 1`),
    index('stock_counts_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
  ],
);

/** One line of a count (0795): one item at one location and batch. */
export const stockCountLines = appSchema.table(
  'stock_count_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    stockCountId: uuid('stock_count_id').notNull(),
    itemId: uuid('item_id').notNull(),
    locationId: uuid('location_id').notNull(),
    batchId: uuid('batch_id'),
    systemQuantity: numeric('system_quantity', { precision: 18, scale: 4 }),
    countedQuantity: numeric('counted_quantity', { precision: 18, scale: 4 }),
    varianceQuantity: numeric('variance_quantity', { precision: 18, scale: 4 }),
    varianceValueNpr: numeric('variance_value_npr', { precision: 18, scale: 2 }),
    countedBy: uuid('counted_by'),
    countedAt: timestamp('counted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_count_lines_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_count_lines_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('stock_count_lines_tenant_org_count_item_location_batch_unique')
      .on(t.tenantId, t.organizationId, t.stockCountId, t.itemId, t.locationId, t.batchId)
      .nullsNotDistinct(),
    foreignKey({
      name: 'stock_count_lines_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_count_lines_count_fk',
      columns: [t.tenantId, t.organizationId, t.stockCountId],
      foreignColumns: [stockCounts.tenantId, stockCounts.organizationId, stockCounts.id],
    }),
    foreignKey({
      name: 'stock_count_lines_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [catalogItems.tenantId, catalogItems.id],
    }),
    foreignKey({
      name: 'stock_count_lines_location_fk',
      columns: [t.tenantId, t.organizationId, t.locationId],
      foreignColumns: [
        warehouseLocations.tenantId,
        warehouseLocations.organizationId,
        warehouseLocations.id,
      ],
    }),
    foreignKey({
      name: 'stock_count_lines_batch_fk',
      columns: [t.tenantId, t.organizationId, t.itemId, t.batchId],
      foreignColumns: [
        stockBatches.tenantId,
        stockBatches.organizationId,
        stockBatches.itemId,
        stockBatches.id,
      ],
    }),
    foreignKey({
      name: 'stock_count_lines_counted_by_fk',
      columns: [t.tenantId, t.countedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'stock_count_lines_counted_check',
      sql`${t.countedQuantity} IS NULL OR ${t.countedQuantity} >= 0`,
    ),
    check(
      'stock_count_lines_counted_pair_check',
      sql`((${t.countedQuantity} IS NULL) = (${t.countedBy} IS NULL)) AND ((${t.countedQuantity} IS NULL) = (${t.countedAt} IS NULL))`,
    ),
    check(
      'stock_count_lines_system_check',
      sql`${t.systemQuantity} IS NULL OR ${t.systemQuantity} >= 0`,
    ),
    check(
      'stock_count_lines_variance_check',
      sql`(${t.systemQuantity} IS NULL) = (${t.varianceQuantity} IS NULL)`,
    ),
  ],
);

/** A serial number of a count line (0795): entered by a counter, or expected by the system and not entered. */
export const stockCountSerials = appSchema.table(
  'stock_count_serials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    stockCountLineId: uuid('stock_count_line_id').notNull(),
    serialNo: text('serial_no').notNull(),
    serialId: uuid('serial_id'),
    matchStatus: text('match_status', { enum: STOCK_COUNT_SERIAL_MATCH_STATUSES })
      .notNull()
      .default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_count_serials_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_count_serials_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    uniqueIndex('stock_count_serials_tenant_line_serial_unique').on(
      t.tenantId,
      t.stockCountLineId,
      sql`lower(${t.serialNo})`,
    ),
    foreignKey({
      name: 'stock_count_serials_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_count_serials_line_fk',
      columns: [t.tenantId, t.organizationId, t.stockCountLineId],
      foreignColumns: [
        stockCountLines.tenantId,
        stockCountLines.organizationId,
        stockCountLines.id,
      ],
    }),
    foreignKey({
      name: 'stock_count_serials_serial_fk',
      columns: [t.tenantId, t.organizationId, t.serialId],
      foreignColumns: [stockSerials.tenantId, stockSerials.organizationId, stockSerials.id],
    }),
    check(
      'stock_count_serials_serial_no_check',
      sql`${t.serialNo} = btrim(${t.serialNo}) AND length(${t.serialNo}) BETWEEN 1 AND 100`,
    ),
    check(
      'stock_count_serials_match_status_check',
      sql`${t.matchStatus} in ('pending', 'matched', 'missing', 'unexpected')`,
    ),
    check(
      'stock_count_serials_missing_check',
      sql`${t.matchStatus} <> 'missing' OR ${t.serialId} IS NOT NULL`,
    ),
  ],
);
