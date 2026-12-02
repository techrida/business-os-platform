import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  integer,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { appSchema, tenants } from './platform.js';

const referenceColumns = () => ({
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  version: integer('version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const salesUnits = appSchema.table(
  'sales_units',
  { ...referenceColumns(), code: text('code').notNull() },
  (t) => [
    foreignKey({
      name: 'sales_units_tenant_id_fkey',
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }),
    unique('sales_units_tenant_id_id_key').on(t.tenantId, t.id),
    check('sales_units_code_check', sql`length(trim(${t.code})) BETWEEN 1 AND 20`),
    uniqueIndex('sales_units_folded_code_idx').on(t.tenantId, sql`lower(${t.code})`),
    check('sales_units_version_check', sql`${t.version} >= 1`),
  ],
);
export const hsCodes = appSchema.table(
  'hs_codes',
  {
    ...referenceColumns(),
    code: text('code').notNull(),
    description: text('description').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'hs_codes_tenant_id_fkey',
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }),
    unique('hs_codes_tenant_id_id_key').on(t.tenantId, t.id),
    unique('hs_codes_tenant_id_code_key').on(t.tenantId, t.code),
    check('hs_codes_version_check', sql`${t.version} >= 1`),
    check('hs_codes_code_check', sql`${t.code} ~ '^[0-9]{4,10}$'`),
    check('hs_codes_description_check', sql`length(trim(${t.description})) BETWEEN 1 AND 300`),
  ],
);

export const salesLineTitles = appSchema.table(
  'sales_line_titles',
  {
    ...referenceColumns(),
    title: text('title').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'sales_line_titles_tenant_id_fkey',
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }),
    check('sales_line_titles_title_check', sql`length(trim(${t.title})) BETWEEN 1 AND 500`),
    check('sales_line_titles_version_check', sql`${t.version} >= 1`),
    uniqueIndex('sales_line_titles_lookup_idx').on(t.tenantId, sql`lower(${t.title})`),
  ],
);

const lineValues = () => ({
  title: text('title').notNull(),
  hsCode: text('hs_code'),
  unit: text('unit').notNull(),
});
export const salesLineDefaults = appSchema.table(
  'sales_line_defaults',
  {
    ...referenceColumns(),
    ...lineValues(),
  },
  (t) => [
    foreignKey({
      name: 'sales_line_defaults_tenant_id_fkey',
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }),
    check('sales_line_defaults_version_check', sql`${t.version} >= 1`),
    uniqueIndex('sales_line_defaults_lookup_idx').on(t.tenantId, sql`lower(${t.title})`),
  ],
);

export const salesLineSuggestions = appSchema.table(
  'sales_line_suggestions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    ...lineValues(),
  },
  (t) => [
    foreignKey({
      name: 'sales_line_suggestions_tenant_id_fkey',
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }),
    uniqueIndex('sales_line_suggestions_lookup_idx').on(
      t.tenantId,
      sql`lower(${t.title})`,
      sql`coalesce(${t.hsCode}, '')`,
      sql`lower(${t.unit})`,
    ),
  ],
);
