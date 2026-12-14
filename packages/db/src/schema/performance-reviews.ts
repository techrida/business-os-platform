// People lane (P7): performance-reviews.ts. Filled by H25; tables in plan names/people/tables.md section 3.
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { employees } from './people.js';
import { performanceReviews } from './performance.js';
import { appSchema, organizations, tenants } from './platform.js';
import { projects } from './projects.js';

export const PERFORMANCE_PART_KINDS = ['self', 'manager', 'pm_feedback', 'addendum'] as const;
export const PERFORMANCE_PART_STATUSES = ['draft', 'submitted'] as const;
export const PERFORMANCE_GOAL_STATUSES = ['proposed', 'agreed', 'dropped'] as const;

/** One answer per question id of the template version (rating or text; the other is null). */
export type PerformanceAnswersColumn = Record<string, { rating: number | null; text: string | null }>;

export const performanceReviewParts = appSchema.table(
  'performance_review_parts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    reviewId: uuid('review_id').notNull(),
    partKind: text('part_kind', { enum: PERFORMANCE_PART_KINDS }).notNull(),
    authorEmployeeId: uuid('author_employee_id').notNull(),
    projectId: uuid('project_id'),
    answers: jsonb('answers').$type<PerformanceAnswersColumn>().default(sql`'{}'::jsonb`),
    status: text('status', { enum: PERFORMANCE_PART_STATUSES }).notNull().default('draft'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    answersPurgedAt: timestamp('answers_purged_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('performance_review_parts_tenant_id_unique').on(t.tenantId, t.id),
    unique('performance_review_parts_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'performance_review_parts_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'performance_review_parts_review_fk',
      columns: [t.tenantId, t.organizationId, t.reviewId],
      foreignColumns: [
        performanceReviews.tenantId,
        performanceReviews.organizationId,
        performanceReviews.id,
      ],
    }),
    foreignKey({
      name: 'performance_review_parts_author_employee_fk',
      columns: [t.tenantId, t.organizationId, t.authorEmployeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'performance_review_parts_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    uniqueIndex('performance_review_parts_author_unique')
      .on(
        t.tenantId,
        t.organizationId,
        t.reviewId,
        t.partKind,
        t.authorEmployeeId,
        sql`COALESCE(${t.projectId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      )
      .where(sql`${t.partKind} <> 'addendum'`),
    index('performance_review_parts_tenant_org_review_idx').on(
      t.tenantId,
      t.organizationId,
      t.reviewId,
    ),
    index('performance_review_parts_tenant_org_author_idx').on(
      t.tenantId,
      t.organizationId,
      t.authorEmployeeId,
    ),
    check(
      'performance_review_parts_part_kind_check',
      sql`${t.partKind} in ('self', 'manager', 'pm_feedback', 'addendum')`,
    ),
    check(
      'performance_review_parts_status_check',
      sql`${t.status} in ('draft', 'submitted')`,
    ),
    check(
      'performance_review_parts_project_check',
      sql`(${t.partKind} = 'pm_feedback') = (${t.projectId} IS NOT NULL)`,
    ),
    check(
      'performance_review_parts_submitted_check',
      sql`(${t.status} = 'submitted') = (${t.submittedAt} IS NOT NULL)`,
    ),
    check('performance_review_parts_version_check', sql`${t.version} >= 1`),
  ],
);

export const performanceGoals = appSchema.table(
  'performance_goals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    reviewId: uuid('review_id').notNull(),
    title: text('title').notNull(),
    measure: text('measure'),
    target: text('target'),
    weight: numeric('weight', { precision: 5, scale: 2 }),
    status: text('status', { enum: PERFORMANCE_GOAL_STATUSES }).notNull().default('proposed'),
    selfScore: numeric('self_score', { precision: 4, scale: 2 }),
    managerScore: numeric('manager_score', { precision: 4, scale: 2 }),
    sortOrder: integer('sort_order').notNull().default(0),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('performance_goals_tenant_id_unique').on(t.tenantId, t.id),
    unique('performance_goals_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'performance_goals_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'performance_goals_review_fk',
      columns: [t.tenantId, t.organizationId, t.reviewId],
      foreignColumns: [
        performanceReviews.tenantId,
        performanceReviews.organizationId,
        performanceReviews.id,
      ],
    }),
    index('performance_goals_tenant_org_review_idx').on(
      t.tenantId,
      t.organizationId,
      t.reviewId,
      t.sortOrder,
    ),
    check(
      'performance_goals_status_check',
      sql`${t.status} in ('proposed', 'agreed', 'dropped')`,
    ),
    check(
      'performance_goals_weight_check',
      sql`${t.weight} IS NULL OR ${t.weight} BETWEEN 0 AND 100`,
    ),
    check('performance_goals_title_check', sql`length(btrim(${t.title})) BETWEEN 1 AND 300`),
    check('performance_goals_version_check', sql`${t.version} >= 1`),
  ],
);
