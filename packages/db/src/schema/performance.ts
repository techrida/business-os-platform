// People lane (P7): performance.ts. Filled by H24; tables in plan names/people/tables.md section 3.
// The published-version guard trigger lives in 0430_performance_templates_cycles.sql only.
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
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

import { users } from './identity.js';
import { employees } from './people.js';
import { appSchema, organizations, tenants } from './platform.js';

export const PERFORMANCE_TEMPLATE_STATUSES = ['active', 'retired'] as const;
export const PERFORMANCE_TEMPLATE_VERSION_STATUSES = ['draft', 'published'] as const;
export const PERFORMANCE_CYCLE_STATUSES = [
  'draft',
  'self_review',
  'manager_review',
  'moderation',
  'released',
  'closed',
  'discarded',
] as const;
export const PERFORMANCE_REVIEW_STATUSES = [
  'not_started',
  'self_submitted',
  'manager_submitted',
  'moderated',
  'released',
  'acknowledged',
  'finalised',
] as const;

/** The stored spec; the contracts' PerformanceTemplateSpecSchema is the authority (H24 section 7). */
export interface PerformanceTemplateSpecJson {
  ratingScale: { min: number; max: number; labels: { value: number; label: string }[] };
  sections: {
    id: string;
    title: string;
    answeredBy: ('self' | 'manager' | 'pm_feedback')[];
    questions: {
      id: string;
      label: string;
      kind: 'rating' | 'text';
      required: boolean;
      weight: number | null;
    }[];
  }[];
  goalsEnabled: boolean;
}

export const performanceTemplates = appSchema.table(
  'performance_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    name: text('name').notNull(),
    status: text('status', { enum: PERFORMANCE_TEMPLATE_STATUSES }).notNull().default('active'),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('performance_templates_tenant_id_unique').on(t.tenantId, t.id),
    unique('performance_templates_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'performance_templates_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'performance_templates_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    uniqueIndex('performance_templates_tenant_org_active_name_unique')
      .on(t.tenantId, t.organizationId, sql`lower(btrim(${t.name}))`)
      .where(sql`${t.status} = 'active'`),
    check('performance_templates_status_check', sql`${t.status} in ('active', 'retired')`),
    check('performance_templates_name_check', sql`length(btrim(${t.name})) BETWEEN 1 AND 120`),
    check('performance_templates_version_check', sql`${t.version} >= 1`),
  ],
);

export const performanceTemplateVersions = appSchema.table(
  'performance_template_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    templateId: uuid('template_id').notNull(),
    versionNo: integer('version_no').notNull(),
    spec: jsonb('spec').$type<PerformanceTemplateSpecJson>().notNull(),
    status: text('status', { enum: PERFORMANCE_TEMPLATE_VERSION_STATUSES })
      .notNull()
      .default('draft'),
    publishedBy: uuid('published_by'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('performance_template_versions_tenant_id_unique').on(t.tenantId, t.id),
    unique('performance_template_versions_tenant_org_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.id,
    ),
    unique('performance_template_versions_tenant_org_template_version_unique').on(
      t.tenantId,
      t.organizationId,
      t.templateId,
      t.versionNo,
    ),
    foreignKey({
      name: 'performance_template_versions_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'performance_template_versions_template_fk',
      columns: [t.tenantId, t.organizationId, t.templateId],
      foreignColumns: [
        performanceTemplates.tenantId,
        performanceTemplates.organizationId,
        performanceTemplates.id,
      ],
    }),
    foreignKey({
      name: 'performance_template_versions_published_by_user_fk',
      columns: [t.tenantId, t.publishedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'performance_template_versions_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'performance_template_versions_status_check',
      sql`${t.status} in ('draft', 'published')`,
    ),
    check(
      'performance_template_versions_published_check',
      sql`(${t.status} = 'published') = (${t.publishedAt} IS NOT NULL) AND (${t.publishedAt} IS NULL) = (${t.publishedBy} IS NULL)`,
    ),
    check('performance_template_versions_version_no_check', sql`${t.versionNo} >= 1`),
    check('performance_template_versions_version_check', sql`${t.version} >= 1`),
  ],
);

export const performanceCycles = appSchema.table(
  'performance_cycles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    name: text('name').notNull(),
    periodStart: date('period_start', { mode: 'string' }).notNull(),
    periodEnd: date('period_end', { mode: 'string' }).notNull(),
    templateVersionId: uuid('template_version_id').notNull(),
    status: text('status', { enum: PERFORMANCE_CYCLE_STATUSES }).notNull().default('draft'),
    selfDue: date('self_due', { mode: 'string' }),
    managerDue: date('manager_due', { mode: 'string' }),
    releaseOn: date('release_on', { mode: 'string' }),
    openedAt: timestamp('opened_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('performance_cycles_tenant_id_unique').on(t.tenantId, t.id),
    unique('performance_cycles_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'performance_cycles_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'performance_cycles_template_version_fk',
      columns: [t.tenantId, t.organizationId, t.templateVersionId],
      foreignColumns: [
        performanceTemplateVersions.tenantId,
        performanceTemplateVersions.organizationId,
        performanceTemplateVersions.id,
      ],
    }),
    foreignKey({
      name: 'performance_cycles_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('performance_cycles_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
    check(
      'performance_cycles_status_check',
      sql`${t.status} in ('draft', 'self_review', 'manager_review', 'moderation', 'released', 'closed', 'discarded')`,
    ),
    check('performance_cycles_dates_check', sql`${t.periodEnd} >= ${t.periodStart}`),
    check(
      'performance_cycles_closed_check',
      sql`(${t.status} = 'closed') = (${t.closedAt} IS NOT NULL)`,
    ),
    check('performance_cycles_name_check', sql`length(btrim(${t.name})) BETWEEN 1 AND 160`),
    check('performance_cycles_version_check', sql`${t.version} >= 1`),
  ],
);

export const performanceCycleParticipants = appSchema.table(
  'performance_cycle_participants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    cycleId: uuid('cycle_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    addedBy: uuid('added_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('performance_cycle_participants_tenant_id_unique').on(t.tenantId, t.id),
    unique('performance_cycle_participants_tenant_org_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.id,
    ),
    unique('performance_cycle_participants_tenant_org_cycle_employee_unique').on(
      t.tenantId,
      t.organizationId,
      t.cycleId,
      t.employeeId,
    ),
    foreignKey({
      name: 'performance_cycle_participants_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'performance_cycle_participants_cycle_fk',
      columns: [t.tenantId, t.organizationId, t.cycleId],
      foreignColumns: [
        performanceCycles.tenantId,
        performanceCycles.organizationId,
        performanceCycles.id,
      ],
    }).onDelete('cascade'),
    foreignKey({
      name: 'performance_cycle_participants_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'performance_cycle_participants_added_by_user_fk',
      columns: [t.tenantId, t.addedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
  ],
);

export const performanceReviews = appSchema.table(
  'performance_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    cycleId: uuid('cycle_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    managerEmployeeId: uuid('manager_employee_id'),
    status: text('status', { enum: PERFORMANCE_REVIEW_STATUSES }).notNull().default('not_started'),
    managerRating: numeric('manager_rating', { precision: 4, scale: 2 }),
    finalRating: numeric('final_rating', { precision: 4, scale: 2 }),
    moderationNote: text('moderation_note'),
    moderatedAt: timestamp('moderated_at', { withTimezone: true }),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    acknowledgementComment: text('acknowledgement_comment'),
    employeeDisagrees: boolean('employee_disagrees').notNull().default(false),
    finalisedAt: timestamp('finalised_at', { withTimezone: true }),
    finaliseReason: text('finalise_reason'),
    contentSha256: text('content_sha256'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('performance_reviews_tenant_id_unique').on(t.tenantId, t.id),
    unique('performance_reviews_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('performance_reviews_tenant_org_cycle_employee_unique').on(
      t.tenantId,
      t.organizationId,
      t.cycleId,
      t.employeeId,
    ),
    foreignKey({
      name: 'performance_reviews_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'performance_reviews_cycle_fk',
      columns: [t.tenantId, t.organizationId, t.cycleId],
      foreignColumns: [
        performanceCycles.tenantId,
        performanceCycles.organizationId,
        performanceCycles.id,
      ],
    }),
    foreignKey({
      name: 'performance_reviews_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'performance_reviews_manager_employee_fk',
      columns: [t.tenantId, t.organizationId, t.managerEmployeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    index('performance_reviews_tenant_org_employee_idx').on(
      t.tenantId,
      t.organizationId,
      t.employeeId,
    ),
    index('performance_reviews_tenant_org_manager_idx').on(
      t.tenantId,
      t.organizationId,
      t.managerEmployeeId,
    ),
    check(
      'performance_reviews_status_check',
      sql`${t.status} in ('not_started', 'self_submitted', 'manager_submitted', 'moderated', 'released', 'acknowledged', 'finalised')`,
    ),
    check(
      'performance_reviews_finalised_at_check',
      sql`(${t.status} = 'finalised') = (${t.finalisedAt} IS NOT NULL) AND (${t.finalisedAt} IS NULL) = (${t.contentSha256} IS NULL)`,
    ),
    check('performance_reviews_version_check', sql`${t.version} >= 1`),
  ],
);
