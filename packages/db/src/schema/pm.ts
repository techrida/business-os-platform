// Drizzle tables for migration 0225_p5_pm_execution: project management work (US-209, D-P5-04, D-P5-14), shaped on
// Plane Community Edition v1.5.1's relational model (AGPL-3.0, like this repository): states, labels, cycles, work
// items and their assignees, labels, relations, cycle membership and comments, and saved views. sort_order and
// sequence are double precision (Plane's FloatField), read as JS numbers. The SQL in
// migrations/0225_p5_pm_execution.sql is the source of truth; this file only types the queries, so keep the two in
// step. projects.test.ts compares them. Every table is entity-owned (ADR 0027) and belongs to one project.
// Not modelled here: timesheet_entries_work_item_fk, which 0225 adds to 0224's timesheet_entries in SQL only.
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  doublePrecision,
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
import { appSchema, organizations, tenants } from './platform.js';
import { projectMilestones, projects, projectTeamMembers } from './projects.js';

/** Plane's five state groups. */
export const PM_STATE_GROUPS = [
  'backlog',
  'unstarted',
  'started',
  'completed',
  'cancelled',
] as const;
export const PM_PRIORITIES = ['urgent', 'high', 'medium', 'low', 'none'] as const;
/** Plane's relation kinds between two work items of one project. */
export const PM_RELATION_TYPES = [
  'blocked_by',
  'relates_to',
  'duplicate',
  'start_before',
  'finish_before',
] as const;
/** The five layouts a saved view may use (D-P5-14). */
export const PM_LAYOUTS = ['kanban', 'list', 'spreadsheet', 'calendar', 'gantt'] as const;

export const pmStates = appSchema.table(
  'pm_states',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    name: text('name').notNull(),
    group: text('group', { enum: PM_STATE_GROUPS }).notNull(),
    color: text('color').notNull(),
    sequence: doublePrecision('sequence').notNull().default(65535),
    isDefault: boolean('is_default').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('pm_states_tenant_id_unique').on(t.tenantId, t.id),
    unique('pm_states_tenant_org_project_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.id,
    ),
    unique('pm_states_tenant_org_project_name_unique').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.name,
    ),
    foreignKey({
      name: 'pm_states_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'pm_states_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    check('pm_states_name_check', sql`length(btrim(${t.name})) BETWEEN 1 AND 100`),
    check(
      'pm_states_group_check',
      sql`${t.group} in ('backlog', 'unstarted', 'started', 'completed', 'cancelled')`,
    ),
    check('pm_states_color_check', sql`${t.color} ~ '^#[0-9A-Fa-f]{6}$'`),
    check(
      'pm_states_sequence_check',
      sql`${t.sequence} > '-Infinity'::float8 AND ${t.sequence} < 'Infinity'::float8`,
    ),
    check('pm_states_version_check', sql`${t.version} >= 1`),
    uniqueIndex('pm_states_one_default_per_project')
      .on(t.tenantId, t.organizationId, t.projectId)
      .where(sql`${t.isDefault}`),
  ],
);

export const pmLabels = appSchema.table(
  'pm_labels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    name: text('name').notNull(),
    color: text('color').notNull(),
    parentId: uuid('parent_id'),
    sortOrder: doublePrecision('sort_order').notNull().default(65535),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('pm_labels_tenant_id_unique').on(t.tenantId, t.id),
    unique('pm_labels_tenant_org_project_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.id,
    ),
    unique('pm_labels_tenant_org_project_name_unique').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.name,
    ),
    foreignKey({
      name: 'pm_labels_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'pm_labels_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'pm_labels_parent_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.parentId],
      foreignColumns: [t.tenantId, t.organizationId, t.projectId, t.id],
    }),
    check('pm_labels_name_check', sql`length(btrim(${t.name})) BETWEEN 1 AND 100`),
    check('pm_labels_color_check', sql`${t.color} ~ '^#[0-9A-Fa-f]{6}$'`),
    check('pm_labels_parent_check', sql`${t.parentId} IS DISTINCT FROM ${t.id}`),
    check(
      'pm_labels_sort_order_check',
      sql`${t.sortOrder} > '-Infinity'::float8 AND ${t.sortOrder} < 'Infinity'::float8`,
    ),
    check('pm_labels_version_check', sql`${t.version} >= 1`),
  ],
);

export const pmCycles = appSchema.table(
  'pm_cycles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    startDate: date('start_date', { mode: 'string' }),
    endDate: date('end_date', { mode: 'string' }),
    ownedBy: uuid('owned_by').notNull(),
    sortOrder: doublePrecision('sort_order').notNull().default(65535),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('pm_cycles_tenant_id_unique').on(t.tenantId, t.id),
    unique('pm_cycles_tenant_org_project_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.id,
    ),
    foreignKey({
      name: 'pm_cycles_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'pm_cycles_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'pm_cycles_owned_by_user_fk',
      columns: [t.tenantId, t.ownedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('pm_cycles_name_check', sql`length(btrim(${t.name})) BETWEEN 1 AND 200`),
    check(
      'pm_cycles_dates_check',
      sql`${t.startDate} IS NULL OR ${t.endDate} IS NULL OR ${t.startDate} <= ${t.endDate}`,
    ),
    check(
      'pm_cycles_sort_order_check',
      sql`${t.sortOrder} > '-Infinity'::float8 AND ${t.sortOrder} < 'Infinity'::float8`,
    ),
    check('pm_cycles_version_check', sql`${t.version} >= 1`),
  ],
);

export const pmWorkItems = appSchema.table(
  'pm_work_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    sequenceId: integer('sequence_id').notNull(),
    name: text('name').notNull(),
    descriptionHtml: text('description_html').notNull().default(''),
    descriptionStripped: text('description_stripped').notNull().default(''),
    priority: text('priority', { enum: PM_PRIORITIES }).notNull().default('none'),
    stateId: uuid('state_id').notNull(),
    parentId: uuid('parent_id'),
    milestoneId: uuid('milestone_id'),
    estimateHours: numeric('estimate_hours', { precision: 7, scale: 2 }),
    sortOrder: doublePrecision('sort_order').notNull().default(65535),
    startDate: date('start_date', { mode: 'string' }),
    targetDate: date('target_date', { mode: 'string' }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdBy: uuid('created_by'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('pm_work_items_tenant_id_unique').on(t.tenantId, t.id),
    unique('pm_work_items_tenant_org_project_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.id,
    ),
    unique('pm_work_items_tenant_org_project_sequence_unique').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.sequenceId,
    ),
    foreignKey({
      name: 'pm_work_items_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'pm_work_items_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'pm_work_items_state_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.stateId],
      foreignColumns: [pmStates.tenantId, pmStates.organizationId, pmStates.projectId, pmStates.id],
    }),
    foreignKey({
      name: 'pm_work_items_parent_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.parentId],
      foreignColumns: [t.tenantId, t.organizationId, t.projectId, t.id],
    }),
    foreignKey({
      name: 'pm_work_items_milestone_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.milestoneId],
      foreignColumns: [
        projectMilestones.tenantId,
        projectMilestones.organizationId,
        projectMilestones.projectId,
        projectMilestones.id,
      ],
    }),
    foreignKey({
      name: 'pm_work_items_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('pm_work_items_sequence_check', sql`${t.sequenceId} >= 1`),
    check('pm_work_items_name_check', sql`length(btrim(${t.name})) BETWEEN 1 AND 500`),
    check(
      'pm_work_items_priority_check',
      sql`${t.priority} in ('urgent', 'high', 'medium', 'low', 'none')`,
    ),
    check('pm_work_items_parent_check', sql`${t.parentId} IS DISTINCT FROM ${t.id}`),
    check(
      'pm_work_items_sort_order_check',
      sql`${t.sortOrder} > 0 AND ${t.sortOrder} < 'Infinity'::float8`,
    ),
    check(
      'pm_work_items_estimate_check',
      sql`${t.estimateHours} IS NULL OR ${t.estimateHours} >= 0`,
    ),
    check(
      'pm_work_items_dates_check',
      sql`${t.startDate} IS NULL OR ${t.targetDate} IS NULL OR ${t.startDate} <= ${t.targetDate}`,
    ),
    check('pm_work_items_version_check', sql`${t.version} >= 1`),
    index('pm_work_items_tenant_org_project_state_sort_idx').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.stateId,
      t.sortOrder,
    ),
    index('pm_work_items_tenant_org_project_parent_idx').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.parentId,
    ),
  ],
);

export const pmWorkItemAssignees = appSchema.table(
  'pm_work_item_assignees',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    workItemId: uuid('work_item_id').notNull(),
    userId: uuid('user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('pm_work_item_assignees_tenant_id_unique').on(t.tenantId, t.id),
    unique('pm_work_item_assignees_tenant_org_item_user_unique').on(
      t.tenantId,
      t.organizationId,
      t.workItemId,
      t.userId,
    ),
    foreignKey({
      name: 'pm_work_item_assignees_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'pm_work_item_assignees_work_item_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.workItemId],
      foreignColumns: [
        pmWorkItems.tenantId,
        pmWorkItems.organizationId,
        pmWorkItems.projectId,
        pmWorkItems.id,
      ],
    }),
    foreignKey({
      name: 'pm_work_item_assignees_team_member_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.userId],
      foreignColumns: [
        projectTeamMembers.tenantId,
        projectTeamMembers.organizationId,
        projectTeamMembers.projectId,
        projectTeamMembers.userId,
      ],
    }),
    index('pm_work_item_assignees_tenant_user_idx').on(t.tenantId, t.userId),
  ],
);

export const pmWorkItemLabels = appSchema.table(
  'pm_work_item_labels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    workItemId: uuid('work_item_id').notNull(),
    labelId: uuid('label_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('pm_work_item_labels_tenant_id_unique').on(t.tenantId, t.id),
    unique('pm_work_item_labels_tenant_org_item_label_unique').on(
      t.tenantId,
      t.organizationId,
      t.workItemId,
      t.labelId,
    ),
    foreignKey({
      name: 'pm_work_item_labels_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'pm_work_item_labels_work_item_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.workItemId],
      foreignColumns: [
        pmWorkItems.tenantId,
        pmWorkItems.organizationId,
        pmWorkItems.projectId,
        pmWorkItems.id,
      ],
    }),
    foreignKey({
      name: 'pm_work_item_labels_label_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.labelId],
      foreignColumns: [pmLabels.tenantId, pmLabels.organizationId, pmLabels.projectId, pmLabels.id],
    }),
  ],
);

export const pmWorkItemRelations = appSchema.table(
  'pm_work_item_relations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    workItemId: uuid('work_item_id').notNull(),
    relatedWorkItemId: uuid('related_work_item_id').notNull(),
    relationType: text('relation_type', { enum: PM_RELATION_TYPES }).notNull(),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('pm_work_item_relations_tenant_id_unique').on(t.tenantId, t.id),
    unique('pm_work_item_relations_tenant_org_pair_unique').on(
      t.tenantId,
      t.organizationId,
      t.workItemId,
      t.relatedWorkItemId,
    ),
    foreignKey({
      name: 'pm_work_item_relations_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'pm_work_item_relations_work_item_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.workItemId],
      foreignColumns: [
        pmWorkItems.tenantId,
        pmWorkItems.organizationId,
        pmWorkItems.projectId,
        pmWorkItems.id,
      ],
    }),
    foreignKey({
      name: 'pm_work_item_relations_related_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.relatedWorkItemId],
      foreignColumns: [
        pmWorkItems.tenantId,
        pmWorkItems.organizationId,
        pmWorkItems.projectId,
        pmWorkItems.id,
      ],
    }),
    foreignKey({
      name: 'pm_work_item_relations_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'pm_work_item_relations_type_check',
      sql`${t.relationType} in ('blocked_by', 'relates_to', 'duplicate', 'start_before', 'finish_before')`,
    ),
    check('pm_work_item_relations_self_check', sql`${t.workItemId} <> ${t.relatedWorkItemId}`),
    index('pm_work_item_relations_tenant_org_related_idx').on(
      t.tenantId,
      t.organizationId,
      t.relatedWorkItemId,
    ),
  ],
);

export const pmCycleWorkItems = appSchema.table(
  'pm_cycle_work_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    cycleId: uuid('cycle_id').notNull(),
    workItemId: uuid('work_item_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('pm_cycle_work_items_tenant_id_unique').on(t.tenantId, t.id),
    unique('pm_cycle_work_items_tenant_org_item_unique').on(
      t.tenantId,
      t.organizationId,
      t.workItemId,
    ),
    foreignKey({
      name: 'pm_cycle_work_items_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'pm_cycle_work_items_cycle_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.cycleId],
      foreignColumns: [pmCycles.tenantId, pmCycles.organizationId, pmCycles.projectId, pmCycles.id],
    }),
    foreignKey({
      name: 'pm_cycle_work_items_work_item_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.workItemId],
      foreignColumns: [
        pmWorkItems.tenantId,
        pmWorkItems.organizationId,
        pmWorkItems.projectId,
        pmWorkItems.id,
      ],
    }),
    index('pm_cycle_work_items_tenant_org_cycle_idx').on(t.tenantId, t.organizationId, t.cycleId),
  ],
);

export const pmWorkItemComments = appSchema.table(
  'pm_work_item_comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    workItemId: uuid('work_item_id').notNull(),
    authorUserId: uuid('author_user_id').notNull(),
    commentHtml: text('comment_html').notNull(),
    commentStripped: text('comment_stripped').notNull().default(''),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('pm_work_item_comments_tenant_id_unique').on(t.tenantId, t.id),
    foreignKey({
      name: 'pm_work_item_comments_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'pm_work_item_comments_work_item_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.workItemId],
      foreignColumns: [
        pmWorkItems.tenantId,
        pmWorkItems.organizationId,
        pmWorkItems.projectId,
        pmWorkItems.id,
      ],
    }),
    foreignKey({
      name: 'pm_work_item_comments_author_user_fk',
      columns: [t.tenantId, t.authorUserId],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'pm_work_item_comments_body_check',
      sql`length(btrim(${t.commentHtml})) BETWEEN 1 AND 200000`,
    ),
    index('pm_work_item_comments_tenant_org_item_idx').on(
      t.tenantId,
      t.organizationId,
      t.workItemId,
      t.createdAt,
    ),
  ],
);

export const pmSavedViews = appSchema.table(
  'pm_saved_views',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    filters: jsonb('filters')
      .notNull()
      .default(sql`'{}'::jsonb`),
    displayFilters: jsonb('display_filters').notNull(),
    displayProperties: jsonb('display_properties')
      .notNull()
      .default(sql`'{}'::jsonb`),
    shared: boolean('shared').notNull().default(false),
    isLocked: boolean('is_locked').notNull().default(false),
    sortOrder: doublePrecision('sort_order').notNull().default(65535),
    ownedBy: uuid('owned_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('pm_saved_views_tenant_id_unique').on(t.tenantId, t.id),
    foreignKey({
      name: 'pm_saved_views_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'pm_saved_views_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'pm_saved_views_owned_by_user_fk',
      columns: [t.tenantId, t.ownedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('pm_saved_views_name_check', sql`length(btrim(${t.name})) BETWEEN 1 AND 200`),
    check(
      'pm_saved_views_json_check',
      sql`jsonb_typeof(${t.filters}) = 'object' AND jsonb_typeof(${t.displayFilters}) = 'object' AND jsonb_typeof(${t.displayProperties}) = 'object'`,
    ),
    check(
      'pm_saved_views_layout_check',
      sql`(${t.displayFilters}->>'layout' in ('kanban', 'list', 'spreadsheet', 'calendar', 'gantt')) IS TRUE`,
    ),
    check(
      'pm_saved_views_sort_order_check',
      sql`${t.sortOrder} > '-Infinity'::float8 AND ${t.sortOrder} < 'Infinity'::float8`,
    ),
    check('pm_saved_views_version_check', sql`${t.version} >= 1`),
    index('pm_saved_views_tenant_org_project_idx').on(t.tenantId, t.organizationId, t.projectId),
  ],
);
