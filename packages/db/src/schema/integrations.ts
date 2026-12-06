import { sql } from 'drizzle-orm';
import {
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';

export const INTEGRATION_CONNECTION_STATUSES = ['draft', 'active', 'error', 'disabled'] as const;
export const INTEGRATION_CALL_STATUSES = ['queued', 'running', 'succeeded', 'dead'] as const;
export const INTEGRATION_CALL_DIRECTIONS = ['out', 'in'] as const;

/** Postgres `bytea` as a Node Buffer (copied from schema/audit.ts: drizzle-orm 0.45 has no built-in bytea column). */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

export const integrationConnections = appSchema.table(
  'integration_connections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    adapterKey: text('adapter_key').notNull(),
    name: text('name').notNull(),
    config: jsonb('config')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    credentialsCiphertext: bytea('credentials_ciphertext'),
    status: text('status', { enum: INTEGRATION_CONNECTION_STATUSES }).notNull().default('draft'),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    lastOkAt: timestamp('last_ok_at', { withTimezone: true }),
    lastError: text('last_error'),
    syncCursor: jsonb('sync_cursor'),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'integration_connections_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'integration_connections_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    unique('integration_connections_tenant_id_unique').on(t.tenantId, t.id),
    unique('integration_connections_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('integration_connections_tenant_org_adapter_name_unique').on(
      t.tenantId,
      t.organizationId,
      t.adapterKey,
      t.name,
    ),
    check(
      'integration_connections_status_check',
      sql`${t.status} in ('draft', 'active', 'error', 'disabled')`,
    ),
  ],
);

export const integrationCalls = appSchema.table(
  'integration_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    connectionId: uuid('connection_id').notNull(),
    direction: text('direction', { enum: INTEGRATION_CALL_DIRECTIONS }).notNull(),
    operation: text('operation').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    status: text('status', { enum: INTEGRATION_CALL_STATUSES }).notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    inputCiphertext: bytea('input_ciphertext'),
    requestSummary: jsonb('request_summary'),
    responseSummary: jsonb('response_summary'),
    externalRef: text('external_ref'),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      name: 'integration_calls_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'integration_calls_connection_fk',
      columns: [t.tenantId, t.organizationId, t.connectionId],
      foreignColumns: [
        integrationConnections.tenantId,
        integrationConnections.organizationId,
        integrationConnections.id,
      ],
    }),
    unique('integration_calls_tenant_connection_direction_key_unique').on(
      t.tenantId,
      t.connectionId,
      t.direction,
      t.idempotencyKey,
    ),
    check('integration_calls_direction_check', sql`${t.direction} in ('out', 'in')`),
    check(
      'integration_calls_status_check',
      sql`${t.status} in ('queued', 'running', 'succeeded', 'dead')`,
    ),
    index('integration_calls_queued_next_attempt_idx')
      .on(t.nextAttemptAt)
      .where(sql`${t.status} = 'queued'`),
    index('integration_calls_running_claimed_idx')
      .on(t.claimedAt)
      .where(sql`${t.status} = 'running'`),
    index('integration_calls_tenant_connection_created_idx').on(
      t.tenantId,
      t.connectionId,
      t.createdAt.desc(),
    ),
  ],
);
