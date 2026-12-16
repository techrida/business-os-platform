// Finance schema file, filled by F26 (P7). Created empty by F00 so no later unit edits packages/db/src/index.ts.
// report_layouts, report_layout_lines (0630, P7 unit F26).
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  integer,
  jsonb,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { adviserSignoffs } from './gl-books.js';
import { appSchema, organizations, tenants } from './platform.js';

export const REPORT_LAYOUT_KINDS = ['profit_and_loss', 'balance_sheet', 'cash_flow'] as const;
export const REPORT_LAYOUT_STATUSES = ['draft', 'active', 'retired'] as const;
export const REPORT_LAYOUT_LINE_KINDS = ['accounts', 'subtotal', 'formula'] as const;

/** The selector of a layout line (names/finance/tables.md report_layout_lines). */
export interface ReportLineSelector {
  types?: ('asset' | 'liability' | 'equity' | 'income' | 'expense')[] | undefined;
  codeFrom?: string | undefined;
  codeTo?: string | undefined;
  codes?: string[] | undefined;
  cashFlowTag?: 'operating' | 'investing' | 'financing' | 'cash' | undefined;
  lines?: number[] | undefined;
  formula?: string | undefined;
}

export const reportLayouts = appSchema.table(
  'report_layouts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    kind: text('kind', { enum: REPORT_LAYOUT_KINDS }).notNull(),
    name: text('name').notNull(),
    /** The layout number per kind (1, 2, ...), not a row version. */
    version: integer('version').notNull(),
    status: text('status', { enum: REPORT_LAYOUT_STATUSES }).notNull().default('draft'),
    isExample: boolean('is_example').notNull().default(true),
    signoffId: uuid('signoff_id'),
    rowVersion: integer('row_version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('report_layouts_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'report_layouts_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'report_layouts_signoff_fk',
      columns: [t.tenantId, t.organizationId, t.signoffId],
      foreignColumns: [
        adviserSignoffs.tenantId,
        adviserSignoffs.organizationId,
        adviserSignoffs.id,
      ],
    }),
    unique('report_layouts_tenant_org_kind_version_unique').on(
      t.tenantId,
      t.organizationId,
      t.kind,
      t.version,
    ),
    uniqueIndex('report_layouts_tenant_org_kind_active_unique')
      .on(t.tenantId, t.organizationId, t.kind)
      .where(sql`${t.status} = 'active'`),
    check(
      'report_layouts_kind_check',
      sql`${t.kind} in ('profit_and_loss', 'balance_sheet', 'cash_flow')`,
    ),
    check('report_layouts_status_check', sql`${t.status} in ('draft', 'active', 'retired')`),
    check('report_layouts_name_check', sql`btrim(${t.name}) <> ''`),
    check('report_layouts_row_version_check', sql`${t.rowVersion} >= 1`),
    check('report_layouts_version_check', sql`${t.version} >= 1`),
  ],
);

export const reportLayoutLines = appSchema.table(
  'report_layout_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    layoutId: uuid('layout_id').notNull(),
    lineNo: integer('line_no').notNull(),
    label: text('label').notNull(),
    parentLineId: uuid('parent_line_id'),
    kind: text('kind', { enum: REPORT_LAYOUT_LINE_KINDS }).notNull(),
    selector: jsonb('selector')
      .$type<ReportLineSelector>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    sign: smallint('sign').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('report_layout_lines_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'report_layout_lines_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'report_layout_lines_layout_fk',
      columns: [t.tenantId, t.organizationId, t.layoutId],
      foreignColumns: [reportLayouts.tenantId, reportLayouts.organizationId, reportLayouts.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'report_layout_lines_parent_line_fk',
      columns: [t.tenantId, t.organizationId, t.parentLineId],
      foreignColumns: [t.tenantId, t.organizationId, t.id],
    }).onDelete('cascade'),
    unique('report_layout_lines_tenant_org_layout_line_no_unique').on(
      t.tenantId,
      t.organizationId,
      t.layoutId,
      t.lineNo,
    ),
    check('report_layout_lines_kind_check', sql`${t.kind} in ('accounts', 'subtotal', 'formula')`),
    check('report_layout_lines_sign_check', sql`${t.sign} in (1, -1)`),
    check('report_layout_lines_label_check', sql`btrim(${t.label}) <> ''`),
    check('report_layout_lines_selector_check', sql`jsonb_typeof(${t.selector}) = 'object'`),
  ],
);
