// Drizzle tables for migrations 0306_webhook_subscriptions and 0307_webhook_deliveries (unit X-S04).
// The SQL files are the source of truth; this file only types the queries, so keep them in step (a change is a new
// migration, never an edit of 0306 or 0307). webhook_subscriptions has the audit trigger with secret_ciphertext and
// url redacted; webhook_deliveries is on the check-audit allowlist (rewritten on every attempt, like app.outbox).
// Both carry the tenant policy tenant_isolation, which Drizzle cannot express.
import { sql } from 'drizzle-orm';
import {
  check,
  customType,
  foreignKey,
  index,
  integer,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { domainEvents } from './events.js';
import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';

/** Postgres bytea as a Node Buffer (the sealed signing secret). */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

/** Mirrors webhook_subscriptions_status_check. */
export const WEBHOOK_SUBSCRIPTION_STATUSES = ['active', 'paused', 'disabled'] as const;
/** Mirrors webhook_deliveries_status_check. */
export const WEBHOOK_DELIVERY_STATUSES = ['pending', 'sending', 'delivered', 'dead'] as const;

/** One webhook an administrator added. "Delete" sets deletedAt; the row stays so its deliveries keep their parent. */
export const webhookSubscriptions = appSchema.table(
  'webhook_subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    name: text('name').notNull(),
    /** Always https (CHECK); the API also refuses an address that resolves to a private network. */
    url: text('url').notNull(),
    /** FieldCipher.encrypt(secret, 'webhook_subscriptions:<id>'). Never returned by a read. */
    secretCiphertext: bytea('secret_ciphertext').notNull(),
    /** Keys of DOMAIN_EVENTS whose entry has webhook: true. At least one. */
    eventTypes: text('event_types').array().notNull(),
    status: text('status', { enum: WEBHOOK_SUBSCRIPTION_STATUSES }).notNull().default('active'),
    /** Dead deliveries in a row. Reset to 0 by a delivered row; 20 switches the webhook off. */
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    disabledReason: text('disabled_reason'),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    unique('webhook_subscriptions_tenant_id_unique').on(t.tenantId, t.id),
    unique('webhook_subscriptions_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'webhook_subscriptions_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'webhook_subscriptions_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'webhook_subscriptions_status_check',
      sql`${t.status} in ('active', 'paused', 'disabled')`,
    ),
    check('webhook_subscriptions_url_check', sql`${t.url} like 'https://%'`),
    check('webhook_subscriptions_event_types_check', sql`cardinality(${t.eventTypes}) >= 1`),
    uniqueIndex('webhook_subscriptions_tenant_org_name_unique')
      .on(t.tenantId, t.organizationId, t.name)
      .where(sql`${t.deletedAt} IS NULL`),
  ],
);

/** One attempt record of sending one event to one webhook. Same claim columns as app.outbox. */
export const webhookDeliveries = appSchema.table(
  'webhook_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    subscriptionId: uuid('subscription_id').notNull(),
    /** app.domain_events.id */
    eventId: uuid('event_id').notNull(),
    /** 0 from the fan-out; a replay inserts a new row with the highest replaySeq of the pair plus 1. */
    replaySeq: integer('replay_seq').notNull().default(0),
    status: text('status', { enum: WEBHOOK_DELIVERY_STATUSES }).notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    /** Set when a drainer claims the row; an old value on a `sending` row means the drainer crashed. */
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    /** HTTP status of the last answer. */
    responseStatus: integer('response_status'),
    /** At most 2048 characters (cutLastError). */
    lastError: text('last_error'),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('webhook_deliveries_tenant_subscription_event_replay_unique').on(
      t.tenantId,
      t.subscriptionId,
      t.eventId,
      t.replaySeq,
    ),
    foreignKey({
      name: 'webhook_deliveries_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'webhook_deliveries_subscription_fk',
      columns: [t.tenantId, t.organizationId, t.subscriptionId],
      foreignColumns: [
        webhookSubscriptions.tenantId,
        webhookSubscriptions.organizationId,
        webhookSubscriptions.id,
      ],
    }),
    foreignKey({
      name: 'webhook_deliveries_event_fk',
      columns: [t.tenantId, t.organizationId, t.eventId],
      foreignColumns: [domainEvents.tenantId, domainEvents.organizationId, domainEvents.id],
    }),
    check(
      'webhook_deliveries_status_check',
      sql`${t.status} in ('pending', 'sending', 'delivered', 'dead')`,
    ),
    // Not tenant-leading on purpose, as outbox_pending_next_attempt_idx (notify.ts:115-117).
    index('webhook_deliveries_pending_next_attempt_idx')
      .on(t.nextAttemptAt)
      .where(sql`${t.status} = 'pending'`),
    index('webhook_deliveries_sending_claimed_idx')
      .on(t.claimedAt)
      .where(sql`${t.status} = 'sending'`),
    index('webhook_deliveries_tenant_subscription_created_idx').on(
      t.tenantId,
      t.subscriptionId,
      sql`${t.createdAt} desc`,
    ),
  ],
);
