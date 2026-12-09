// People lane (P7): people-retention.ts. Filled by H05; tables in plan names/people/tables.md section 3.
import { sql } from 'drizzle-orm';
import {
  check,
  date,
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

export const RETENTION_DATA_CLASSES = [
  'checkin_photo',
  'checkin_location',
  'raw_punches',
  'leave_evidence',
  'employee_file',
  'performance_reviews',
] as const;
export const RETENTION_RUN_OUTCOMES = ['not_set', 'nothing_due', 'purged'] as const;

export const retentionRuns = appSchema.table(
  'retention_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    runDate: date('run_date', { mode: 'string' }).notNull(),
    dataClass: text('data_class', { enum: RETENTION_DATA_CLASSES }).notNull(),
    retentionMonths: integer('retention_months'),
    cutOff: date('cut_off', { mode: 'string' }),
    outcome: text('outcome', { enum: RETENTION_RUN_OUTCOMES }).notNull(),
    purgedCount: integer('purged_count').notNull().default(0),
    detail: jsonb('detail')
      .$type<Record<string, number>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('retention_runs_tenant_id_unique').on(t.tenantId, t.id),
    unique('retention_runs_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('retention_runs_tenant_org_date_class_unique').on(
      t.tenantId,
      t.organizationId,
      t.runDate,
      t.dataClass,
    ),
    foreignKey({
      name: 'retention_runs_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    index('retention_runs_tenant_org_class_date_idx').on(
      t.tenantId,
      t.organizationId,
      t.dataClass,
      t.runDate,
    ),
    check(
      'retention_runs_data_class_check',
      sql`${t.dataClass} in ('checkin_photo', 'checkin_location', 'raw_punches', 'leave_evidence', 'employee_file', 'performance_reviews')`,
    ),
    check(
      'retention_runs_outcome_check',
      sql`${t.outcome} in ('not_set', 'nothing_due', 'purged')`,
    ),
    check(
      'retention_runs_not_set_check',
      sql`(${t.outcome} = 'not_set') = (${t.retentionMonths} IS NULL) AND (${t.retentionMonths} IS NULL) = (${t.cutOff} IS NULL)`,
    ),
    check(
      'retention_runs_count_check',
      sql`${t.purgedCount} >= 0 AND (${t.outcome} = 'purged') = (${t.purgedCount} > 0)`,
    ),
  ],
);
