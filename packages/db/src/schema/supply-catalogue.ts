import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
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
import { appSchema, tenants } from './platform.js';
import { taxCodes } from './quotations.js';
import { salesUnits } from './sales-reference.js';

export const CATALOG_ITEM_TYPES = ['stock', 'non_stock', 'service'] as const;
export const CATALOG_ITEM_TRACKINGS = ['none', 'serial', 'batch'] as const;
export const CATALOG_STATUSES = ['active', 'retired'] as const;

/** Item categories (0715). Tenant-wide; nested by `parent_id`. */
export const catalogCategories = appSchema.table(
  'catalog_categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    parentId: uuid('parent_id'),
    status: text('status', { enum: CATALOG_STATUSES }).notNull().default('active'),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('catalog_categories_tenant_id_unique').on(t.tenantId, t.id),
    uniqueIndex('catalog_categories_tenant_code_unique').on(t.tenantId, sql`lower(${t.code})`),
    foreignKey({
      name: 'catalog_categories_parent_fk',
      columns: [t.tenantId, t.parentId],
      foreignColumns: [t.tenantId, t.id],
    }),
    check('catalog_categories_code_check', sql`length(btrim(${t.code})) BETWEEN 1 AND 40`),
    check('catalog_categories_name_check', sql`length(btrim(${t.name})) BETWEEN 1 AND 200`),
    check(
      'catalog_categories_parent_self_check',
      sql`${t.parentId} IS NULL OR ${t.parentId} <> ${t.id}`,
    ),
    check('catalog_categories_status_check', sql`${t.status} in ('active', 'retired')`),
    check(
      'catalog_categories_retired_check',
      sql`(${t.status} = 'retired') = (${t.retiredAt} IS NOT NULL)`,
    ),
    check('catalog_categories_version_check', sql`${t.version} >= 1`),
  ],
);

/** Items: goods and services (0715). `quotation_lines.catalog_item_id` points here once Commercial C13 lands. */
export const catalogItems = appSchema.table(
  'catalog_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    itemType: text('item_type', { enum: CATALOG_ITEM_TYPES }).notNull(),
    tracking: text('tracking', { enum: CATALOG_ITEM_TRACKINGS }).notNull().default('none'),
    unitId: uuid('unit_id').notNull(),
    hsCode: text('hs_code'),
    categoryId: uuid('category_id'),
    defaultTaxCodeId: uuid('default_tax_code_id'),
    brand: text('brand'),
    model: text('model'),
    warrantyMonths: integer('warranty_months'),
    isSold: boolean('is_sold').notNull().default(true),
    isPurchased: boolean('is_purchased').notNull().default(true),
    /** NPR; only for non_stock and service items. Hidden without inventory.cost.read. */
    standardCost: numeric('standard_cost', { precision: 18, scale: 2 }),
    status: text('status', { enum: CATALOG_STATUSES }).notNull().default('active'),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('catalog_items_tenant_id_unique').on(t.tenantId, t.id),
    uniqueIndex('catalog_items_tenant_code_unique').on(t.tenantId, sql`lower(${t.code})`),
    index('catalog_items_tenant_category_idx').on(t.tenantId, t.categoryId),
    index('catalog_items_tenant_status_idx').on(t.tenantId, t.status),
    index('catalog_items_tenant_name_idx').on(t.tenantId, sql`lower(${t.name})`),
    foreignKey({
      name: 'catalog_items_unit_fk',
      columns: [t.tenantId, t.unitId],
      foreignColumns: [salesUnits.tenantId, salesUnits.id],
    }),
    foreignKey({
      name: 'catalog_items_category_fk',
      columns: [t.tenantId, t.categoryId],
      foreignColumns: [catalogCategories.tenantId, catalogCategories.id],
    }),
    foreignKey({
      name: 'catalog_items_default_tax_code_fk',
      columns: [t.tenantId, t.defaultTaxCodeId],
      foreignColumns: [taxCodes.tenantId, taxCodes.id],
    }),
    check('catalog_items_code_check', sql`length(btrim(${t.code})) BETWEEN 1 AND 40`),
    check('catalog_items_name_check', sql`length(btrim(${t.name})) BETWEEN 1 AND 200`),
    check('catalog_items_item_type_check', sql`${t.itemType} in ('stock', 'non_stock', 'service')`),
    check('catalog_items_tracking_check', sql`${t.tracking} in ('none', 'serial', 'batch')`),
    check(
      'catalog_items_tracking_stock_check',
      sql`${t.tracking} = 'none' OR ${t.itemType} = 'stock'`,
    ),
    check('catalog_items_hs_code_check', sql`${t.hsCode} IS NULL OR ${t.hsCode} ~ '^[0-9]{4,10}$'`),
    check('catalog_items_hs_kind_check', sql`${t.hsCode} IS NULL OR ${t.itemType} <> 'service'`),
    check(
      'catalog_items_category_check',
      sql`${t.itemType} <> 'stock' OR ${t.categoryId} IS NOT NULL`,
    ),
    check(
      'catalog_items_standard_cost_check',
      sql`${t.standardCost} IS NULL OR (${t.itemType} in ('non_stock', 'service') AND ${t.standardCost} >= 0)`,
    ),
    check(
      'catalog_items_warranty_months_check',
      sql`${t.warrantyMonths} IS NULL OR ${t.warrantyMonths} BETWEEN 0 AND 240`,
    ),
    check('catalog_items_status_check', sql`${t.status} in ('active', 'retired')`),
    check(
      'catalog_items_retired_check',
      sql`(${t.status} = 'retired') = (${t.retiredAt} IS NOT NULL)`,
    ),
    check('catalog_items_version_check', sql`${t.version} >= 1`),
  ],
);

/** Dated sale prices (0716). Append-only (trigger catalog_item_prices_append_only). */
export const catalogItemPrices = appSchema.table(
  'catalog_item_prices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    itemId: uuid('item_id').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    unitPrice: numeric('unit_price', { precision: 18, scale: 2 }).notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('catalog_item_prices_tenant_id_unique').on(t.tenantId, t.id),
    unique('catalog_item_prices_tenant_item_currency_from_unique').on(
      t.tenantId,
      t.itemId,
      t.currency,
      t.effectiveFrom,
    ),
    foreignKey({
      name: 'catalog_item_prices_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [catalogItems.tenantId, catalogItems.id],
    }),
    foreignKey({
      name: 'catalog_item_prices_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('catalog_item_prices_currency_check', sql`${t.currency} in ('NPR', 'INR', 'USD')`),
    check('catalog_item_prices_unit_price_check', sql`${t.unitPrice} >= 0`),
  ],
);
