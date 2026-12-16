// Supply tables of this area (P7). Filled by the Supply unit that creates them.
// Supply tables of unit S32: stock adjustments, their lines and serial numbers (migration 0775).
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

import { approvalRequests } from './approvals.js';
import { expenseAccounts } from './company-accounts.js';
import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';
import { catalogItems } from './supply-catalogue.js';
import { stockSerials } from './supply-serials.js';
import { stockBatches } from './supply-stock.js';
import { warehouseLocations, warehouses } from './supply-warehouses.js';

const money = (name: string) => numeric(name, { precision: 18, scale: 2 });
const quantity = (name: string) => numeric(name, { precision: 18, scale: 4 });

export const STOCK_ADJUSTMENT_REASON_CODES = [
  'damage',
  'loss',
  'found',
  'count_variance',
  'opening_balance',
  'scrap',
  'correction',
  'landed_cost',
] as const;
export const STOCK_ADJUSTMENT_SOURCES = [
  'manual',
  'count',
  'return',
  'import',
  'activation',
] as const;
export const STOCK_ADJUSTMENT_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'rejected',
  'discarded',
] as const;
export const STOCK_OPENING_CASES = [
  'billed_expensed',
  'billed_before_books',
  'unbilled',
  'unbilled_used',
] as const;

/** A stock adjustment (0775). Numbered at submit from series ADJ; stock moves when its approval is approved. */
export const stockAdjustments = appSchema.table(
  'stock_adjustments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    reasonCode: text('reason_code', { enum: STOCK_ADJUSTMENT_REASON_CODES }).notNull(),
    source: text('source', { enum: STOCK_ADJUSTMENT_SOURCES }).notNull().default('manual'),
    sourceId: uuid('source_id'),
    warehouseId: uuid('warehouse_id').notNull(),
    note: text('note'),
    requestedBy: uuid('requested_by').notNull(),
    approvalRequestId: uuid('approval_request_id'),
    status: text('status', { enum: STOCK_ADJUSTMENT_STATUSES }).notNull().default('draft'),
    totalValueNpr: money('total_value_npr').notNull().default('0'),
    occurredOn: date('occurred_on', { mode: 'string' }),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    discardedAt: timestamp('discarded_at', { withTimezone: true }),
    number: text('number'),
    numberSeq: integer('number_seq'),
    fiscalYear: text('fiscal_year'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_adjustments_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_adjustments_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('stock_adjustments_tenant_org_number_unique').on(t.tenantId, t.organizationId, t.number),
    unique('stock_adjustments_tenant_org_fy_seq_unique').on(
      t.tenantId,
      t.organizationId,
      t.fiscalYear,
      t.numberSeq,
    ),
    foreignKey({
      name: 'stock_adjustments_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_adjustments_warehouse_fk',
      columns: [t.tenantId, t.organizationId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.organizationId, warehouses.id],
    }),
    foreignKey({
      name: 'stock_adjustments_requested_by_fk',
      columns: [t.tenantId, t.requestedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'stock_adjustments_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.approvalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    check(
      'stock_adjustments_reason_code_check',
      sql`${t.reasonCode} in ('damage', 'loss', 'found', 'count_variance', 'opening_balance', 'scrap', 'correction', 'landed_cost')`,
    ),
    check(
      'stock_adjustments_source_check',
      sql`${t.source} in ('manual', 'count', 'return', 'import', 'activation')`,
    ),
    check(
      'stock_adjustments_source_id_check',
      sql`(${t.source} in ('manual', 'activation')) = (${t.sourceId} IS NULL)`,
    ),
    check(
      'stock_adjustments_status_check',
      sql`${t.status} in ('draft', 'pending_approval', 'approved', 'rejected', 'discarded')`,
    ),
    check(
      'stock_adjustments_number_status_check',
      sql`${t.status} in ('draft', 'discarded') OR ${t.number} IS NOT NULL`,
    ),
    check(
      'stock_adjustments_approval_check',
      sql`${t.status} in ('draft', 'discarded') OR ${t.approvalRequestId} IS NOT NULL`,
    ),
    check(
      'stock_adjustments_decided_check',
      sql`(${t.status} in ('approved', 'rejected')) = (${t.decidedAt} IS NOT NULL)`,
    ),
    check('stock_adjustments_total_value_check', sql`${t.totalValueNpr} >= 0`),
    check(
      'stock_adjustments_number_tuple_check',
      sql`((${t.number} IS NULL) = (${t.numberSeq} IS NULL)) AND ((${t.number} IS NULL) = (${t.fiscalYear} IS NULL))`,
    ),
    check('stock_adjustments_number_seq_check', sql`${t.numberSeq} IS NULL OR ${t.numberSeq} >= 1`),
    check('stock_adjustments_version_check', sql`${t.version} >= 1`),
    index('stock_adjustments_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
    index('stock_adjustments_tenant_org_source_idx').on(
      t.tenantId,
      t.organizationId,
      t.source,
      t.sourceId,
    ),
  ],
);

/** One line of an adjustment (0775). `quantity_delta` is signed; `value_npr` is the signed line value. */
export const stockAdjustmentLines = appSchema.table(
  'stock_adjustment_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    stockAdjustmentId: uuid('stock_adjustment_id').notNull(),
    lineNo: integer('line_no').notNull(),
    itemId: uuid('item_id').notNull(),
    locationId: uuid('location_id'),
    batchId: uuid('batch_id'),
    quantityDelta: quantity('quantity_delta').notNull(),
    unitValueNpr: money('unit_value_npr'),
    valueNpr: money('value_npr').notNull().default('0'),
    openingCase: text('opening_case', { enum: STOCK_OPENING_CASES }),
    expenseAccountId: uuid('expense_account_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_adjustment_lines_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_adjustment_lines_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('stock_adjustment_lines_tenant_org_adjustment_line_no_unique').on(
      t.tenantId,
      t.organizationId,
      t.stockAdjustmentId,
      t.lineNo,
    ),
    foreignKey({
      name: 'stock_adjustment_lines_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_adjustment_lines_adjustment_fk',
      columns: [t.tenantId, t.organizationId, t.stockAdjustmentId],
      foreignColumns: [
        stockAdjustments.tenantId,
        stockAdjustments.organizationId,
        stockAdjustments.id,
      ],
    }),
    foreignKey({
      name: 'stock_adjustment_lines_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [catalogItems.tenantId, catalogItems.id],
    }),
    foreignKey({
      name: 'stock_adjustment_lines_location_fk',
      columns: [t.tenantId, t.organizationId, t.locationId],
      foreignColumns: [
        warehouseLocations.tenantId,
        warehouseLocations.organizationId,
        warehouseLocations.id,
      ],
    }),
    foreignKey({
      name: 'stock_adjustment_lines_batch_fk',
      columns: [t.tenantId, t.organizationId, t.itemId, t.batchId],
      foreignColumns: [
        stockBatches.tenantId,
        stockBatches.organizationId,
        stockBatches.itemId,
        stockBatches.id,
      ],
    }),
    foreignKey({
      name: 'stock_adjustment_lines_expense_account_fk',
      columns: [t.tenantId, t.organizationId, t.expenseAccountId],
      foreignColumns: [
        expenseAccounts.tenantId,
        expenseAccounts.organizationId,
        expenseAccounts.id,
      ],
    }),
    check(
      'stock_adjustment_lines_place_check',
      sql`${t.quantityDelta} = 0 OR ${t.locationId} IS NOT NULL`,
    ),
    check(
      'stock_adjustment_lines_unit_value_check',
      sql`(${t.quantityDelta} <= 0 OR ${t.unitValueNpr} IS NOT NULL) AND (${t.unitValueNpr} IS NULL OR ${t.unitValueNpr} >= 0)`,
    ),
    check(
      'stock_adjustment_lines_opening_case_check',
      sql`${t.openingCase} IS NULL OR ${t.openingCase} in ('billed_expensed', 'billed_before_books', 'unbilled', 'unbilled_used')`,
    ),
    check(
      'stock_adjustment_lines_expense_account_check',
      sql`((${t.openingCase} in ('billed_expensed', 'unbilled_used')) IS NOT DISTINCT FROM (${t.expenseAccountId} IS NOT NULL)) OR (${t.openingCase} IS NULL AND ${t.expenseAccountId} IS NULL)`,
    ),
    index('stock_adjustment_lines_tenant_org_item_idx').on(t.tenantId, t.organizationId, t.itemId),
  ],
);

/** Serial numbers a line names (0775): a decrease names live units; an increase names units it will create. */
export const stockAdjustmentSerials = appSchema.table(
  'stock_adjustment_serials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    stockAdjustmentLineId: uuid('stock_adjustment_line_id').notNull(),
    serialNo: text('serial_no').notNull(),
    serialId: uuid('serial_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_adjustment_serials_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_adjustment_serials_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    uniqueIndex('stock_adjustment_serials_tenant_line_serial_unique').on(
      t.tenantId,
      t.stockAdjustmentLineId,
      sql`lower(${t.serialNo})`,
    ),
    foreignKey({
      name: 'stock_adjustment_serials_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_adjustment_serials_line_fk',
      columns: [t.tenantId, t.organizationId, t.stockAdjustmentLineId],
      foreignColumns: [
        stockAdjustmentLines.tenantId,
        stockAdjustmentLines.organizationId,
        stockAdjustmentLines.id,
      ],
    }),
    foreignKey({
      name: 'stock_adjustment_serials_serial_fk',
      columns: [t.tenantId, t.organizationId, t.serialId],
      foreignColumns: [stockSerials.tenantId, stockSerials.organizationId, stockSerials.id],
    }),
    check(
      'stock_adjustment_serials_serial_no_check',
      sql`${t.serialNo} = btrim(${t.serialNo}) AND length(${t.serialNo}) BETWEEN 1 AND 100`,
    ),
  ],
);
