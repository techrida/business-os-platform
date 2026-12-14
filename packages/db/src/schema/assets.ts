// Finance schema file, filled by F23 (P7). Created empty by F00 so no later unit edits packages/db/src/index.ts.
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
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
import { costCenters } from './cost-centers.js';
import { adviserSignoffs } from './gl-books.js';
import { users } from './identity.js';
import { vendorBillLines } from './payables.js';
import { appSchema, organizations, tenants } from './platform.js';
import { purchaseOrderLines, receiptLines, receiptSerials } from './procurement-orders.js';
import { projects } from './projects.js';

export const ASSET_DEPRECIATION_METHODS = ['straight_line', 'diminishing_balance', 'none'] as const;
export const ASSET_CLASS_STATUSES = ['active', 'retired'] as const;
export const FIXED_ASSET_STATUSES = ['draft', 'active', 'disposed'] as const;
export const ASSET_HOLDER_KINDS = ['employee', 'department', 'location'] as const;
const money = (name: string) => numeric(name, { precision: 18, scale: 2 });
const ts = (name: string) => timestamp(name, { withTimezone: true });

export const assetClasses = appSchema.table(
  'asset_classes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    name: text('name').notNull(),
    method: text('method', { enum: ASSET_DEPRECIATION_METHODS }).notNull(),
    rateBp: integer('rate_bp'),
    usefulLifeMonths: integer('useful_life_months'),
    residualPct: numeric('residual_pct', { precision: 5, scale: 2 }).notNull().default('0'),
    isExample: boolean('is_example').notNull().default(true),
    signoffId: uuid('signoff_id'),
    status: text('status', { enum: ASSET_CLASS_STATUSES }).notNull().default('active'),
    retiredAt: ts('retired_at'),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('asset_classes_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    uniqueIndex('asset_classes_tenant_org_name_unique').on(
      t.tenantId,
      t.organizationId,
      sql`lower(${t.name})`,
    ),
    foreignKey({
      name: 'asset_classes_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'asset_classes_signoff_fk',
      columns: [t.tenantId, t.organizationId, t.signoffId],
      foreignColumns: [
        adviserSignoffs.tenantId,
        adviserSignoffs.organizationId,
        adviserSignoffs.id,
      ],
    }),
    check(
      'asset_classes_method_check',
      sql`${t.method} in ('straight_line','diminishing_balance','none')`,
    ),
    check('asset_classes_status_check', sql`${t.status} in ('active','retired')`),
    check('asset_classes_version_check', sql`${t.version} >= 1`),
    check('asset_classes_name_check', sql`btrim(${t.name}) <> ''`),
    check(
      'asset_classes_method_check2',
      sql`(${t.method} <> 'straight_line' OR ${t.usefulLifeMonths} > 0) AND (${t.method} <> 'diminishing_balance' OR ${t.rateBp} BETWEEN 1 AND 10000)`,
    ),
    check('asset_classes_residual_pct_check', sql`${t.residualPct} BETWEEN 0 AND 100`),
    check(
      'asset_classes_retired_at_check',
      sql`(${t.status} = 'retired') = (${t.retiredAt} IS NOT NULL)`,
    ),
  ],
);
export const fixedAssets = appSchema.table(
  'fixed_assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    number: text('number').notNull(),
    seq: bigint('seq', { mode: 'number' }).notNull(),
    fiscalYear: text('fiscal_year').notNull(),
    name: text('name').notNull(),
    assetClassId: uuid('asset_class_id').notNull(),
    acquiredOn: date('acquired_on', { mode: 'string' }).notNull(),
    inServiceOn: date('in_service_on', { mode: 'string' }),
    cost: money('cost').notNull(),
    status: text('status', { enum: FIXED_ASSET_STATUSES }).notNull().default('draft'),
    purchaseOrderLineId: uuid('purchase_order_line_id'),
    receiptLineId: uuid('receipt_line_id'),
    receiptSerialId: uuid('receipt_serial_id'),
    vendorBillLineId: uuid('vendor_bill_line_id'),
    serialNo: text('serial_no'),
    location: text('location'),
    costCenterId: uuid('cost_center_id'),
    projectId: uuid('project_id'),
    openingAccumulated: money('opening_accumulated').notNull().default('0'),
    disposedOn: date('disposed_on', { mode: 'string' }),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('fixed_assets_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('fixed_assets_tenant_org_number_unique').on(t.tenantId, t.organizationId, t.number),
    unique('fixed_assets_tenant_org_fy_seq_unique').on(
      t.tenantId,
      t.organizationId,
      t.fiscalYear,
      t.seq,
    ),
    foreignKey({
      name: 'fixed_assets_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'fixed_assets_asset_class_fk',
      columns: [t.tenantId, t.organizationId, t.assetClassId],
      foreignColumns: [assetClasses.tenantId, assetClasses.organizationId, assetClasses.id],
    }),
    foreignKey({
      name: 'fixed_assets_purchase_order_line_fk',
      columns: [t.tenantId, t.organizationId, t.purchaseOrderLineId],
      foreignColumns: [
        purchaseOrderLines.tenantId,
        purchaseOrderLines.organizationId,
        purchaseOrderLines.id,
      ],
    }),
    foreignKey({
      name: 'fixed_assets_receipt_line_fk',
      columns: [t.tenantId, t.organizationId, t.receiptLineId],
      foreignColumns: [receiptLines.tenantId, receiptLines.organizationId, receiptLines.id],
    }),
    foreignKey({
      name: 'fixed_assets_receipt_serial_fk',
      columns: [t.tenantId, t.organizationId, t.receiptSerialId],
      foreignColumns: [receiptSerials.tenantId, receiptSerials.organizationId, receiptSerials.id],
    }),
    foreignKey({
      name: 'fixed_assets_vendor_bill_line_fk',
      columns: [t.tenantId, t.organizationId, t.vendorBillLineId],
      foreignColumns: [
        vendorBillLines.tenantId,
        vendorBillLines.organizationId,
        vendorBillLines.id,
      ],
    }),
    foreignKey({
      name: 'fixed_assets_cost_center_fk',
      columns: [t.tenantId, t.organizationId, t.costCenterId],
      foreignColumns: [costCenters.tenantId, costCenters.organizationId, costCenters.id],
    }),
    foreignKey({
      name: 'fixed_assets_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    check('fixed_assets_status_check', sql`${t.status} in ('draft','active','disposed')`),
    check('fixed_assets_version_check', sql`${t.version} >= 1`),
    check('fixed_assets_number_format_check', sql`${t.number} LIKE 'FA-%' AND ${t.seq} >= 1`),
    check('fixed_assets_name_check', sql`btrim(${t.name}) <> ''`),
    check(
      'fixed_assets_cost_check',
      sql`${t.cost} > 0 AND ${t.openingAccumulated} >= 0 AND ${t.openingAccumulated} <= ${t.cost}`,
    ),
    check('fixed_assets_active_check', sql`${t.status} = 'draft' OR ${t.inServiceOn} IS NOT NULL`),
    check(
      'fixed_assets_disposed_check',
      sql`(${t.status} = 'disposed') = (${t.disposedOn} IS NOT NULL)`,
    ),
    index('fixed_assets_tenant_org_class_idx').on(t.tenantId, t.organizationId, t.assetClassId),
    index('fixed_assets_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
    uniqueIndex('fixed_assets_tenant_org_receipt_serial_unique')
      .on(t.tenantId, t.organizationId, t.receiptSerialId)
      .where(sql`${t.receiptSerialId} IS NOT NULL`),
    index('fixed_assets_tenant_org_bill_line_idx')
      .on(t.tenantId, t.organizationId, t.vendorBillLineId)
      .where(sql`${t.vendorBillLineId} IS NOT NULL`),
    index('fixed_assets_tenant_org_receipt_line_idx')
      .on(t.tenantId, t.organizationId, t.receiptLineId)
      .where(sql`${t.receiptLineId} IS NOT NULL`),
  ],
);
export const assetAssignments = appSchema.table(
  'asset_assignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    assetId: uuid('asset_id').notNull(),
    holderKind: text('holder_kind', { enum: ASSET_HOLDER_KINDS }).notNull(),
    holderId: uuid('holder_id'),
    holderLabel: text('holder_label'),
    fromDate: date('from_date', { mode: 'string' }).notNull(),
    toDate: date('to_date', { mode: 'string' }),
    note: text('note'),
    createdBy: uuid('created_by').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('asset_assignments_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'asset_assignments_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'asset_assignments_asset_fk',
      columns: [t.tenantId, t.organizationId, t.assetId],
      foreignColumns: [fixedAssets.tenantId, fixedAssets.organizationId, fixedAssets.id],
    }),
    foreignKey({
      name: 'asset_assignments_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'asset_assignments_holder_kind_check',
      sql`${t.holderKind} in ('employee','department','location')`,
    ),
    check(
      'asset_assignments_dates_check',
      sql`${t.toDate} IS NULL OR ${t.toDate} >= ${t.fromDate}`,
    ),
    check(
      'asset_assignments_holder_check',
      sql`((${t.holderKind} = 'location') = (${t.holderId} IS NULL)) AND (${t.holderKind} <> 'location' OR (${t.holderLabel} IS NOT NULL AND btrim(${t.holderLabel}) <> ''))`,
    ),
    uniqueIndex('asset_assignments_tenant_org_asset_open_unique')
      .on(t.tenantId, t.organizationId, t.assetId)
      .where(sql`${t.toDate} IS NULL`),
    index('asset_assignments_tenant_org_holder_idx').on(
      t.tenantId,
      t.organizationId,
      t.holderKind,
      t.holderId,
    ),
  ],
);
export type AssetClassRow = typeof assetClasses.$inferSelect;
export type FixedAssetRow = typeof fixedAssets.$inferSelect;
export type AssetAssignmentRow = typeof assetAssignments.$inferSelect;
