// Supply tables of unit S36: reorder rules and reorder alerts (migration 0780).
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  integer,
  numeric,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { appSchema, organizations, tenants } from './platform.js';
import { purchaseRequests } from './procurement.js';
import { catalogItems } from './supply-catalogue.js';
import { warehouses } from './supply-warehouses.js';
import { vendors } from './vendors.js';

const quantity = (name: string) => numeric(name, { precision: 18, scale: 4 });

export const REORDER_ALERT_RESOLVED_REASONS = ['restocked', 'rule_off'] as const;

/** A minimum and a reorder quantity for one item in one warehouse (0780). */
export const stockReorderRules = appSchema.table(
  'stock_reorder_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    itemId: uuid('item_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    minQuantity: quantity('min_quantity').notNull(),
    reorderQuantity: quantity('reorder_quantity').notNull(),
    preferredVendorId: uuid('preferred_vendor_id'),
    active: boolean('active').notNull().default(true),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_reorder_rules_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_reorder_rules_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('stock_reorder_rules_tenant_org_item_warehouse_unique').on(
      t.tenantId,
      t.organizationId,
      t.itemId,
      t.warehouseId,
    ),
    foreignKey({
      name: 'stock_reorder_rules_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_reorder_rules_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [catalogItems.tenantId, catalogItems.id],
    }),
    foreignKey({
      name: 'stock_reorder_rules_warehouse_fk',
      columns: [t.tenantId, t.organizationId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.organizationId, warehouses.id],
    }),
    foreignKey({
      name: 'stock_reorder_rules_preferred_vendor_fk',
      columns: [t.tenantId, t.preferredVendorId],
      foreignColumns: [vendors.tenantId, vendors.id],
    }),
    check('stock_reorder_rules_min_quantity_check', sql`${t.minQuantity} >= 0`),
    check('stock_reorder_rules_reorder_quantity_check', sql`${t.reorderQuantity} > 0`),
    check('stock_reorder_rules_version_check', sql`${t.version} >= 1`),
  ],
);

/** An alert is open while `resolved_at` is null; at most one open alert per rule (0780). */
export const stockReorderAlerts = appSchema.table(
  'stock_reorder_alerts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    ruleId: uuid('rule_id').notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
    availableAtOpen: quantity('available_at_open').notNull(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolvedReason: text('resolved_reason', { enum: REORDER_ALERT_RESOLVED_REASONS }),
    purchaseRequestId: uuid('purchase_request_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('stock_reorder_alerts_tenant_id_unique').on(t.tenantId, t.id),
    unique('stock_reorder_alerts_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    uniqueIndex('stock_reorder_alerts_tenant_org_rule_open_unique')
      .on(t.tenantId, t.organizationId, t.ruleId)
      .where(sql`${t.resolvedAt} IS NULL`),
    foreignKey({
      name: 'stock_reorder_alerts_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'stock_reorder_alerts_rule_fk',
      columns: [t.tenantId, t.organizationId, t.ruleId],
      foreignColumns: [
        stockReorderRules.tenantId,
        stockReorderRules.organizationId,
        stockReorderRules.id,
      ],
    }),
    foreignKey({
      name: 'stock_reorder_alerts_purchase_request_fk',
      columns: [t.tenantId, t.organizationId, t.purchaseRequestId],
      foreignColumns: [
        purchaseRequests.tenantId,
        purchaseRequests.organizationId,
        purchaseRequests.id,
      ],
    }),
    check(
      'stock_reorder_alerts_resolved_check',
      sql`(${t.resolvedAt} IS NULL) = (${t.resolvedReason} IS NULL) AND (${t.resolvedReason} IS NULL OR ${t.resolvedReason} in ('restocked', 'rule_off'))`,
    ),
  ],
);
