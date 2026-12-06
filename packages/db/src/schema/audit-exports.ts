// Drizzle table for migration 0304_audit_exports (unit X-S01). The SQL in migrations/0304_audit_exports.sql is the
// source of truth (it also holds the audit trigger and the tenant policy); this file only describes the table so
// queries are typed. Keep the two in step.
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, jsonb, timestamp, uuid } from 'drizzle-orm/pg-core';

import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';

/** One audit-log export: who asked, with which filters, and how many rows the CSV got after the deny filter. */
export const auditExports = appSchema.table(
  'audit_exports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    requestedBy: uuid('requested_by').notNull(),
    filters: jsonb('filters').$type<Record<string, unknown>>().notNull(),
    rowCount: integer('row_count').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'audit_exports_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'audit_exports_requested_by_fk',
      columns: [t.tenantId, t.requestedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('audit_exports_row_count_check', sql`${t.rowCount} >= 0 AND ${t.rowCount} <= 50000`),
    index('audit_exports_tenant_created_idx').on(t.tenantId, t.createdAt.desc()),
  ],
);
