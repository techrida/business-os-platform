// Item and opening stock CSV imports (P7 unit S38; migration 0800). A copy of party_import_batches. The SQL migration
// is the source of truth; this file only types the queries.
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';
import { stockAdjustments } from './supply-adjustments.js';
import { warehouses } from './supply-warehouses.js';

export const STOCK_IMPORT_KINDS = ['items', 'opening_stock'] as const;
export const STOCK_IMPORT_STATUSES = ['previewed', 'committed', 'discarded'] as const;

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const stockImportBatches = appSchema.table(
  'stock_import_batches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    kind: text('kind', { enum: STOCK_IMPORT_KINDS }).notNull(),
    status: text('status', { enum: STOCK_IMPORT_STATUSES }).notNull().default('previewed'),
    fileName: text('file_name').notNull(),
    rowCount: integer('row_count').notNull(),
    validCount: integer('valid_count').notNull(),
    createdCount: integer('created_count').notNull().default(0),
    duplicateCount: integer('duplicate_count').notNull(),
    errorCount: integer('error_count').notNull(),
    rows: jsonb('rows').notNull(),
    warehouseId: uuid('warehouse_id'),
    adjustmentId: uuid('adjustment_id'),
    createdBy: uuid('created_by').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    committedBy: uuid('committed_by'),
    committedAt: ts('committed_at'),
    discardedAt: ts('discarded_at'),
  },
  (t) => [
    unique('stock_import_batches_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_import_batches_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'stock_import_batches_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_import_batches_warehouse_fk',
      columns: [t.tenantId, t.organizationId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.organizationId, warehouses.id],
    }),
    foreignKey({
      name: 'stock_import_batches_adjustment_fk',
      columns: [t.tenantId, t.organizationId, t.adjustmentId],
      foreignColumns: [
        stockAdjustments.tenantId,
        stockAdjustments.organizationId,
        stockAdjustments.id,
      ],
    }),
    foreignKey({
      name: 'stock_import_batches_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'stock_import_batches_committed_by_fk',
      columns: [t.tenantId, t.committedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('stock_import_batches_tenant_org_kind_created_idx').on(
      t.tenantId,
      t.organizationId,
      t.kind,
      t.createdAt,
    ),
    check('stock_import_batches_kind_check', sql`${t.kind} in ('items', 'opening_stock')`),
    check(
      'stock_import_batches_status_check',
      sql`${t.status} in ('previewed', 'committed', 'discarded')`,
    ),
    check(
      'stock_import_batches_warehouse_check',
      sql`${t.kind} <> 'opening_stock' OR ${t.warehouseId} IS NOT NULL`,
    ),
    check(
      'stock_import_batches_committed_check',
      sql`(${t.status} = 'committed') = (${t.committedAt} IS NOT NULL) AND (${t.committedAt} IS NULL) = (${t.committedBy} IS NULL)`,
    ),
    check(
      'stock_import_batches_discarded_check',
      sql`(${t.status} = 'discarded') = (${t.discardedAt} IS NOT NULL)`,
    ),
    check(
      'stock_import_batches_file_name_check',
      sql`btrim(${t.fileName}) <> '' AND length(${t.fileName}) <= 255`,
    ),
    check(
      'stock_import_batches_counts_check',
      sql`${t.rowCount} between 0 and 2000 AND ${t.validCount} >= 0 AND ${t.createdCount} >= 0 AND ${t.duplicateCount} >= 0 AND ${t.errorCount} >= 0 AND ${t.rowCount} = ${t.validCount} + ${t.createdCount} + ${t.duplicateCount} + ${t.errorCount}`,
    ),
    check(
      'stock_import_batches_rows_check',
      sql`jsonb_typeof(${t.rows}) = 'array' AND jsonb_array_length(${t.rows}) = ${t.rowCount}`,
    ),
  ],
);
