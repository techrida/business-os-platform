// Drizzle table for migration 0575_posting_runs (P7 unit F08): runs of the ledger rebuild job. The SQL is the
// source of truth; this file only types the queries. Only apps/api modules/gl/books writes this table.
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
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';

export const POSTING_RUN_KINDS = ['rebuild', 'go_live', 'repost'] as const;
export const POSTING_RUN_STATUSES = ['running', 'clean', 'not_clean', 'failed'] as const;

/** One tie-out as stored in posting_runs.report (the DTO shape of TieOutDto). */
export interface PostingRunTieOut {
  key: string;
  label: string;
  left: string;
  right: string;
  difference: string;
  explainedBy: string | null;
}

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const postingRuns = appSchema.table(
  'posting_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    kind: text('kind', { enum: POSTING_RUN_KINDS }).notNull(),
    generation: integer('generation').notNull(),
    status: text('status', { enum: POSTING_RUN_STATUSES }).notNull().default('running'),
    startedBy: uuid('started_by').notNull(),
    startedAt: ts('started_at').notNull().defaultNow(),
    finishedAt: ts('finished_at'),
    cutoffCreatedAt: ts('cutoff_created_at'),
    lastEventId: uuid('last_event_id'),
    eventCount: integer('event_count').notNull().default(0),
    journalCount: integer('journal_count').notNull().default(0),
    exceptionCount: integer('exception_count').notNull().default(0),
    report: jsonb('report')
      .$type<{ tieOuts?: PostingRunTieOut[] }>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    error: text('error'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'posting_runs_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    unique('posting_runs_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    check('posting_runs_kind_check', sql`${t.kind} in ('rebuild', 'go_live', 'repost')`),
    check(
      'posting_runs_status_check',
      sql`${t.status} in ('running', 'clean', 'not_clean', 'failed')`,
    ),
    foreignKey({
      name: 'posting_runs_started_by_user_fk',
      columns: [t.tenantId, t.startedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'posting_runs_finished_check',
      sql`(${t.status} = 'running') = (${t.finishedAt} IS NULL)`,
    ),
    check('posting_runs_generation_check', sql`${t.generation} >= 1`),
    uniqueIndex('posting_runs_tenant_org_running_unique')
      .on(t.tenantId, t.organizationId)
      .where(sql`${t.status} = 'running'`),
    index('posting_runs_tenant_org_started_idx').on(t.tenantId, t.organizationId, t.startedAt),
  ],
);

export type PostingRunRow = typeof postingRuns.$inferSelect;
