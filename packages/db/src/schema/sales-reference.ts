import { sql } from 'drizzle-orm';
import { check, integer, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { appSchema, tenants } from './platform.js';

const referenceColumns = () => ({
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id')
    .references(() => tenants.id)
    .notNull(),
  code: text('code').notNull(),
  retiredAt: timestamp('retired_at', { withTimezone: true }),
  version: integer('version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const salesUnits = appSchema.table('sales_units', referenceColumns(), (t) => [
  unique().on(t.tenantId, t.id),
  unique().on(t.tenantId, t.code),
  uniqueIndex('sales_units_active_code_idx')
    .on(t.tenantId, sql`lower(${t.code})`)
    .where(sql`${t.retiredAt} IS NULL`),
  check('sales_units_version_check', sql`${t.version} >= 1`),
]);
export const hsCodes = appSchema.table(
  'hs_codes',
  { ...referenceColumns(), description: text('description').notNull() },
  (t) => [
    unique().on(t.tenantId, t.id),
    unique().on(t.tenantId, t.code),
    check('hs_codes_version_check', sql`${t.version} >= 1`),
    check('hs_codes_code_check', sql`${t.code} ~ '^[0-9]{4}([0-9]{2}){0,2}$'`),
    check('hs_codes_description_check', sql`length(trim(${t.description})) BETWEEN 1 AND 300`),
  ],
);
