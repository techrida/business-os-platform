import { sql } from 'drizzle-orm';
import { check, foreignKey, integer, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';

import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';

export const API_CLIENT_STATUSES = ['active', 'revoked', 'expired'] as const;

export const apiClients = appSchema.table(
  'api_clients',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    userId: uuid('user_id').notNull(),
    name: text('name').notNull(),
    permissionKeys: text('permission_keys').array().notNull(),
    status: text('status', { enum: API_CLIENT_STATUSES }).notNull().default('active'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    requestsPerMinute: integer('requests_per_minute').notNull().default(60),
    requestsPerDay: integer('requests_per_day').notNull().default(10000),
    createdBy: uuid('created_by').notNull(),
    revokedBy: uuid('revoked_by'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'api_clients_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'api_clients_user_fk',
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'api_clients_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'api_clients_revoked_by_fk',
      columns: [t.tenantId, t.revokedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    unique('api_clients_tenant_user_unique').on(t.tenantId, t.userId),
    check('api_clients_status_check', sql`${t.status} in ('active', 'revoked', 'expired')`),
    check(
      'api_clients_limits_check',
      sql`${t.requestsPerMinute} >= 1 AND ${t.requestsPerDay} >= 1`,
    ),
  ],
);
