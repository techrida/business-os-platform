// Drizzle table for migration 0301_domain_events: the log of domain events for outside systems (unit X-S03).
// The SQL in migrations/0301_domain_events.sql is the source of truth; this file only types the queries, so keep
// the two in step (a change is a new migration, never an edit of 0301). The table is on the check-audit allowlist,
// so it has no audit trigger. Rows are append-only (trigger domain_events_append_only) and tenant-isolated by the
// policy tenant_isolation; neither can be said in Drizzle.
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { appSchema, organizations, tenants } from './platform.js';

/** Mirrors the actor kind CHECK. `machine` is allowed already; unit X-S08 starts writing it. */
export const DOMAIN_EVENT_ACTOR_KINDS = ['user', 'system', 'zitadel', 'seed', 'machine'] as const;

/** One domain event. Written only by EventsService.publish (apps/api/src/platform/events). */
export const domainEvents = appSchema.table(
  'domain_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    /** A key of DOMAIN_EVENTS (@bos/contracts), for example `approval.decided`. */
    type: text('type').notNull(),
    typeVersion: integer('type_version').notNull().default(1),
    /** The word the audit trail uses for the record (audit.audit_events.entity_type). */
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    payload: jsonb('payload').$type<unknown>().notNull(),
    actorKind: text('actor_kind', { enum: DOMAIN_EVENT_ACTOR_KINDS }).notNull(),
    /** A user uuid or `system:<job>`, the same text as bos.actor_id. */
    actorId: text('actor_id').notNull(),
    correlationId: text('correlation_id').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('domain_events_tenant_id_unique').on(t.tenantId, t.id),
    unique('domain_events_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'domain_events_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    check(
      'domain_events_actor_kind_check',
      sql`${t.actorKind} in ('user', 'system', 'zitadel', 'seed', 'machine')`,
    ),
    check('domain_events_type_version_check', sql`${t.typeVersion} >= 1`),
    index('domain_events_tenant_occurred_idx').on(t.tenantId, t.occurredAt),
    index('domain_events_tenant_type_occurred_idx').on(t.tenantId, t.type, t.occurredAt),
  ],
);
