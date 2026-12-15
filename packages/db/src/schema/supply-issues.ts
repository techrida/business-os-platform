// Stock issue tables (P7 unit S30; migration 0765). Written by StockIssuesService only; stock itself moves through
// StockLedgerService.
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

import { costCenters } from './cost-centers.js';
import { departments, users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';
import { projects } from './projects.js';
import { catalogItems } from './supply-catalogue.js';
import { stockSerials } from './supply-serials.js';
import { stockBatches } from './supply-stock.js';
import { warehouseLocations, warehouses } from './supply-warehouses.js';

export const STOCK_ISSUE_PURPOSES = ['project', 'internal_use', 'fixed_asset'] as const;
export const STOCK_ISSUE_STATUSES = ['draft', 'posted', 'discarded'] as const;

export const stockIssues = appSchema.table(
  'stock_issues',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    purpose: text('purpose', { enum: STOCK_ISSUE_PURPOSES }).notNull(),
    projectId: uuid('project_id'),
    costCenterId: uuid('cost_center_id'),
    departmentId: uuid('department_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    status: text('status', { enum: STOCK_ISSUE_STATUSES }).notNull().default('draft'),
    reversesIssueId: uuid('reverses_issue_id'),
    reason: text('reason'),
    occurredOn: date('occurred_on', { mode: 'string' }),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    postedBy: uuid('posted_by'),
    createdBy: uuid('created_by').notNull(),
    number: text('number'),
    numberSeq: integer('number_seq'),
    fiscalYear: text('fiscal_year'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_issues_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_issues_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('stock_issues_tenant_org_number_unique').on(t.tenantId, t.organizationId, t.number),
    unique('stock_issues_tenant_org_fy_seq_unique').on(
      t.tenantId,
      t.organizationId,
      t.fiscalYear,
      t.numberSeq,
    ),
    index('stock_issues_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
    index('stock_issues_tenant_org_project_idx').on(t.tenantId, t.organizationId, t.projectId),
    foreignKey({
      name: 'stock_issues_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_issues_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'stock_issues_cost_center_fk',
      columns: [t.tenantId, t.organizationId, t.costCenterId],
      foreignColumns: [costCenters.tenantId, costCenters.organizationId, costCenters.id],
    }),
    foreignKey({
      name: 'stock_issues_department_fk',
      columns: [t.tenantId, t.organizationId, t.departmentId],
      foreignColumns: [departments.tenantId, departments.organizationId, departments.id],
    }),
    foreignKey({
      name: 'stock_issues_warehouse_fk',
      columns: [t.tenantId, t.organizationId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.organizationId, warehouses.id],
    }),
    foreignKey({
      name: 'stock_issues_reverses_fk',
      columns: [t.tenantId, t.organizationId, t.reversesIssueId],
      foreignColumns: [t.tenantId, t.organizationId, t.id],
    }),
    foreignKey({
      name: 'stock_issues_posted_by_fk',
      columns: [t.tenantId, t.postedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'stock_issues_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'stock_issues_purpose_check',
      sql`${t.purpose} in ('project', 'internal_use', 'fixed_asset')`,
    ),
    check('stock_issues_status_check', sql`${t.status} in ('draft', 'posted', 'discarded')`),
    check(
      'stock_issues_project_check',
      sql`${t.purpose} <> 'project' OR ${t.projectId} IS NOT NULL`,
    ),
    check(
      'stock_issues_posted_check',
      sql`(${t.status} = 'posted') = (${t.postedAt} IS NOT NULL) AND (${t.postedAt} IS NULL) = (${t.postedBy} IS NULL) AND (${t.postedAt} IS NULL) = (${t.occurredOn} IS NULL)`,
    ),
    check(
      'stock_issues_number_status_check',
      sql`${t.status} <> 'posted' OR ${t.number} IS NOT NULL`,
    ),
    check(
      'stock_issues_reversal_reason_check',
      sql`${t.reversesIssueId} IS NULL OR (${t.reason} IS NOT NULL AND btrim(${t.reason}) <> '')`,
    ),
    check(
      'stock_issues_number_tuple_check',
      sql`(${t.number} IS NULL) = (${t.numberSeq} IS NULL) AND (${t.number} IS NULL) = (${t.fiscalYear} IS NULL)`,
    ),
    check('stock_issues_number_seq_check', sql`${t.numberSeq} IS NULL OR ${t.numberSeq} >= 1`),
    check('stock_issues_version_check', sql`${t.version} >= 1`),
  ],
);

export const stockIssueLines = appSchema.table(
  'stock_issue_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    stockIssueId: uuid('stock_issue_id').notNull(),
    lineNo: integer('line_no').notNull(),
    itemId: uuid('item_id').notNull(),
    locationId: uuid('location_id').notNull(),
    batchId: uuid('batch_id'),
    quantity: numeric('quantity', { precision: 18, scale: 4 }).notNull(),
    costNpr: numeric('cost_npr', { precision: 18, scale: 2 }),
    reversesIssueLineId: uuid('reverses_issue_line_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_issue_lines_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_issue_lines_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('stock_issue_lines_tenant_org_issue_line_no_unique').on(
      t.tenantId,
      t.organizationId,
      t.stockIssueId,
      t.lineNo,
    ),
    foreignKey({
      name: 'stock_issue_lines_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_issue_lines_issue_fk',
      columns: [t.tenantId, t.organizationId, t.stockIssueId],
      foreignColumns: [stockIssues.tenantId, stockIssues.organizationId, stockIssues.id],
    }),
    foreignKey({
      name: 'stock_issue_lines_reverses_fk',
      columns: [t.tenantId, t.organizationId, t.reversesIssueLineId],
      foreignColumns: [t.tenantId, t.organizationId, t.id],
    }),
    foreignKey({
      name: 'stock_issue_lines_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [catalogItems.tenantId, catalogItems.id],
    }),
    foreignKey({
      name: 'stock_issue_lines_location_fk',
      columns: [t.tenantId, t.organizationId, t.locationId],
      foreignColumns: [
        warehouseLocations.tenantId,
        warehouseLocations.organizationId,
        warehouseLocations.id,
      ],
    }),
    foreignKey({
      name: 'stock_issue_lines_batch_fk',
      columns: [t.tenantId, t.organizationId, t.itemId, t.batchId],
      foreignColumns: [
        stockBatches.tenantId,
        stockBatches.organizationId,
        stockBatches.itemId,
        stockBatches.id,
      ],
    }),
    check('stock_issue_lines_quantity_check', sql`${t.quantity} > 0`),
    check('stock_issue_lines_cost_check', sql`${t.costNpr} IS NULL OR ${t.costNpr} >= 0`),
  ],
);

export const stockIssueSerials = appSchema.table(
  'stock_issue_serials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    stockIssueLineId: uuid('stock_issue_line_id').notNull(),
    serialId: uuid('serial_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_issue_serials_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_issue_serials_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('stock_issue_serials_tenant_line_serial_unique').on(
      t.tenantId,
      t.stockIssueLineId,
      t.serialId,
    ),
    foreignKey({
      name: 'stock_issue_serials_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_issue_serials_line_fk',
      columns: [t.tenantId, t.organizationId, t.stockIssueLineId],
      foreignColumns: [
        stockIssueLines.tenantId,
        stockIssueLines.organizationId,
        stockIssueLines.id,
      ],
    }),
    foreignKey({
      name: 'stock_issue_serials_serial_fk',
      columns: [t.tenantId, t.organizationId, t.serialId],
      foreignColumns: [stockSerials.tenantId, stockSerials.organizationId, stockSerials.id],
    }),
  ],
);
