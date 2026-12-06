import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  integer,
  jsonb,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { appSchema, organizations, tenants } from './platform.js';

/** Warehouses and locations are retired, never deleted: stock rows keep naming them. */
export const WAREHOUSE_STATUSES = ['active', 'retired'] as const;
/** Every warehouse has one active `quarantine` and one active `transit` location; any number of `storage` ones. */
export const WAREHOUSE_LOCATION_KINDS = ['storage', 'quarantine', 'transit'] as const;

/** A legal entity's warehouses (0720). One default per entity; the code is unique per entity, case-blind. */
export const warehouses = appSchema.table(
  'warehouses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    /** The shape of PrintAddressSchema (packages/contracts/src/addresses.ts), or null. */
    address: jsonb('address'),
    status: text('status', { enum: WAREHOUSE_STATUSES }).notNull().default('active'),
    isDefault: boolean('is_default').notNull().default(false),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('warehouses_tenant_id_unique').on(t.tenantId, t.id),
    unique('warehouses_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    uniqueIndex('warehouses_tenant_org_code_unique').on(
      t.tenantId,
      t.organizationId,
      sql`lower(${t.code})`,
    ),
    uniqueIndex('warehouses_tenant_org_default_unique')
      .on(t.tenantId, t.organizationId)
      .where(sql`${t.isDefault}`),
    foreignKey({
      name: 'warehouses_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    check('warehouses_code_check', sql`length(btrim(${t.code})) BETWEEN 1 AND 20`),
    check('warehouses_name_check', sql`length(btrim(${t.name})) BETWEEN 1 AND 120`),
    check('warehouses_status_check', sql`${t.status} in ('active', 'retired')`),
    check(
      'warehouses_retired_check',
      sql`(${t.status} = 'retired') = (${t.retiredAt} IS NOT NULL)`,
    ),
    check('warehouses_default_active_check', sql`${t.isDefault} = false OR ${t.status} = 'active'`),
    check('warehouses_version_check', sql`${t.version} >= 1`),
  ],
);

/** The places inside a warehouse (0720). Creating a warehouse creates MAIN, QUARANTINE and TRANSIT. */
export const warehouseLocations = appSchema.table(
  'warehouse_locations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    kind: text('kind', { enum: WAREHOUSE_LOCATION_KINDS }).notNull().default('storage'),
    status: text('status', { enum: WAREHOUSE_STATUSES }).notNull().default('active'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('warehouse_locations_tenant_id_unique').on(t.tenantId, t.id),
    unique('warehouse_locations_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('warehouse_locations_tenant_org_warehouse_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.warehouseId,
      t.id,
    ),
    uniqueIndex('warehouse_locations_tenant_org_warehouse_code_unique').on(
      t.tenantId,
      t.organizationId,
      t.warehouseId,
      sql`lower(${t.code})`,
    ),
    uniqueIndex('warehouse_locations_tenant_org_warehouse_special_unique')
      .on(t.tenantId, t.organizationId, t.warehouseId, t.kind)
      .where(sql`${t.kind} in ('quarantine', 'transit') AND ${t.status} = 'active'`),
    foreignKey({
      name: 'warehouse_locations_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'warehouse_locations_warehouse_fk',
      columns: [t.tenantId, t.organizationId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.organizationId, warehouses.id],
    }),
    check('warehouse_locations_code_check', sql`length(btrim(${t.code})) BETWEEN 1 AND 20`),
    check('warehouse_locations_name_check', sql`length(btrim(${t.name})) BETWEEN 1 AND 120`),
    check('warehouse_locations_kind_check', sql`${t.kind} in ('storage', 'quarantine', 'transit')`),
    check('warehouse_locations_status_check', sql`${t.status} in ('active', 'retired')`),
    check('warehouse_locations_version_check', sql`${t.version} >= 1`),
  ],
);
