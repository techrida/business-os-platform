// Drizzle tables for migration 0545_posting_rules (P7 unit F06): posting rule sets, their rules and posting
// exceptions. The SQL is the source of truth; this file only types the queries. Not modelled here: the trigger
// posting_rules_frozen and the partial unique indexes' WHERE clauses beyond what Drizzle's .where() expresses.
// Only apps/api modules/gl writes these tables.
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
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

import { approvalRequests } from './approvals.js';
import { adviserSignoffs } from './gl-books.js';
import { glAccounts } from './gl.js';
import { users } from './identity.js';
import { postingEvents } from './ledger.js';
import { appSchema, organizations, tenants } from './platform.js';

export const POSTING_RULE_SET_STATUSES = [
  'draft',
  'pending_approval',
  'active',
  'retired',
] as const;
export const POSTING_ACCOUNT_SOURCES = ['role', 'link', 'fixed'] as const;
export const POSTING_EXCEPTION_CODES = [
  'NO_RULE',
  'NO_ACCOUNT',
  'UNBALANCED',
  'PERIOD_CLOSED',
  'PERIOD_NOT_SET_UP',
  'SOURCE_MISSING',
  'EXAMPLE_CONFIG',
  'POSTING_REFUSED_BY_DATABASE',
] as const;
export const POSTING_EXCEPTION_STATUSES = ['open', 'resolved', 'ignored_with_reason'] as const;

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const postingRuleSets = appSchema.table(
  'posting_rule_sets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    version: integer('version').notNull(),
    status: text('status', { enum: POSTING_RULE_SET_STATUSES }).notNull().default('draft'),
    effectiveFrom: date('effective_from', { mode: 'string' }),
    isExample: boolean('is_example').notNull().default(false),
    signoffId: uuid('signoff_id'),
    approvalRequestId: uuid('approval_request_id'),
    createdBy: uuid('created_by').notNull(),
    submittedAt: ts('submitted_at'),
    activatedAt: ts('activated_at'),
    retiredAt: ts('retired_at'),
    rowVersion: integer('row_version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'posting_rule_sets_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    unique('posting_rule_sets_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    check(
      'posting_rule_sets_status_check',
      sql`${t.status} in ('draft', 'pending_approval', 'active', 'retired')`,
    ),
    foreignKey({
      name: 'posting_rule_sets_signoff_fk',
      columns: [t.tenantId, t.organizationId, t.signoffId],
      foreignColumns: [
        adviserSignoffs.tenantId,
        adviserSignoffs.organizationId,
        adviserSignoffs.id,
      ],
    }),
    foreignKey({
      name: 'posting_rule_sets_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.approvalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    foreignKey({
      name: 'posting_rule_sets_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    unique('posting_rule_sets_tenant_org_version_unique').on(
      t.tenantId,
      t.organizationId,
      t.version,
    ),
    uniqueIndex('posting_rule_sets_tenant_org_active_from_unique')
      .on(t.tenantId, t.organizationId, t.effectiveFrom)
      .where(sql`${t.status} = 'active'`),
    uniqueIndex('posting_rule_sets_tenant_org_draft_unique')
      .on(t.tenantId, t.organizationId)
      .where(sql`${t.status} in ('draft', 'pending_approval')`),
    check('posting_rule_sets_version_check', sql`${t.version} >= 1`),
    check(
      'posting_rule_sets_effective_from_check',
      sql`${t.status} = 'draft' OR ${t.effectiveFrom} IS NOT NULL`,
    ),
    check('posting_rule_sets_row_version_check', sql`${t.rowVersion} >= 1`),
  ],
);

export const postingRules = appSchema.table(
  'posting_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    ruleSetId: uuid('rule_set_id').notNull(),
    eventType: text('event_type').notNull(),
    componentKey: text('component_key').notNull(),
    lineNo: integer('line_no').notNull(),
    side: text('side', { enum: ['debit', 'credit'] }).notNull(),
    accountSource: text('account_source', { enum: POSTING_ACCOUNT_SOURCES }).notNull(),
    roleKey: text('role_key'),
    linkPurpose: text('link_purpose'),
    glAccountId: uuid('gl_account_id'),
    condition: jsonb('condition').$type<unknown>(),
    carryDimensions: text('carry_dimensions')
      .array()
      .notNull()
      .default(sql`'{}'`),
    memoTemplate: text('memo_template'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'posting_rules_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    unique('posting_rules_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'posting_rules_rule_set_fk',
      columns: [t.tenantId, t.organizationId, t.ruleSetId],
      foreignColumns: [
        postingRuleSets.tenantId,
        postingRuleSets.organizationId,
        postingRuleSets.id,
      ],
    }),
    check('posting_rules_side_check', sql`${t.side} in ('debit', 'credit')`),
    check(
      'posting_rules_account_source_check',
      sql`${t.accountSource} in ('role', 'link', 'fixed')`,
    ),
    foreignKey({
      name: 'posting_rules_gl_account_fk',
      columns: [t.tenantId, t.organizationId, t.glAccountId],
      foreignColumns: [glAccounts.tenantId, glAccounts.organizationId, glAccounts.id],
    }),
    unique('posting_rules_tenant_org_set_event_component_line_unique').on(
      t.tenantId,
      t.organizationId,
      t.ruleSetId,
      t.eventType,
      t.componentKey,
      t.lineNo,
    ),
    check(
      'posting_rules_account_source_match_check',
      sql`(${t.accountSource} = 'role') = (${t.roleKey} IS NOT NULL) AND (${t.accountSource} = 'link') = (${t.linkPurpose} IS NOT NULL) AND (${t.accountSource} = 'fixed') = (${t.glAccountId} IS NOT NULL)`,
    ),
    check('posting_rules_line_no_check', sql`${t.lineNo} >= 1`),
    index('posting_rules_tenant_org_set_event_idx').on(
      t.tenantId,
      t.organizationId,
      t.ruleSetId,
      t.eventType,
    ),
  ],
);

export const postingExceptions = appSchema.table(
  'posting_exceptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    postingEventId: uuid('posting_event_id').notNull(),
    generation: integer('generation').notNull(),
    code: text('code', { enum: POSTING_EXCEPTION_CODES }).notNull(),
    detail: jsonb('detail')
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    status: text('status', { enum: POSTING_EXCEPTION_STATUSES }).notNull().default('open'),
    attempts: integer('attempts').notNull().default(1),
    resolvedBy: uuid('resolved_by'),
    resolvedAt: ts('resolved_at'),
    reason: text('reason'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'posting_exceptions_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    unique('posting_exceptions_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'posting_exceptions_posting_event_fk',
      columns: [t.tenantId, t.organizationId, t.postingEventId],
      foreignColumns: [postingEvents.tenantId, postingEvents.organizationId, postingEvents.id],
    }),
    check(
      'posting_exceptions_code_check',
      sql`${t.code} in ('NO_RULE', 'NO_ACCOUNT', 'UNBALANCED', 'PERIOD_CLOSED', 'PERIOD_NOT_SET_UP', 'SOURCE_MISSING', 'EXAMPLE_CONFIG', 'POSTING_REFUSED_BY_DATABASE')`,
    ),
    check(
      'posting_exceptions_status_check',
      sql`${t.status} in ('open', 'resolved', 'ignored_with_reason')`,
    ),
    foreignKey({
      name: 'posting_exceptions_resolved_by_user_fk',
      columns: [t.tenantId, t.resolvedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    uniqueIndex('posting_exceptions_tenant_org_event_generation_open_unique')
      .on(t.tenantId, t.organizationId, t.postingEventId, t.generation)
      .where(sql`${t.status} = 'open'`),
    check(
      'posting_exceptions_reason_check',
      sql`${t.status} <> 'ignored_with_reason' OR (${t.reason} IS NOT NULL AND btrim(${t.reason}) <> '')`,
    ),
    check(
      'posting_exceptions_resolved_check',
      sql`(${t.status} = 'open') = (${t.resolvedAt} IS NULL)`,
    ),
    index('posting_exceptions_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
  ],
);
