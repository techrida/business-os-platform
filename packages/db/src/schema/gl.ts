// Drizzle tables for migrations 0520_gl_core and 0521_gl_core_rules (P7 unit F03): the general ledger core.
// Money is numeric(18,2) and FX rates numeric(18,6), read as strings; wrap them in decimal.js, never Number().
// The SQL is the source of truth; this file only types the queries, so keep the two in step.
// gl-schema.test.ts compares them. journals and journal_lines are append-only and written only by the posting
// engine (apps/api modules/gl/engine). Never set createdAt on an insert: journal_lines_same_transaction
// compares journals.created_at with the transaction start time.
// Not modelled here (SQL only): the triggers of 0521, the privileges and the tenant policy.
import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { adviserSignoffs } from './gl-books.js';
import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';

export const GL_ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'income', 'expense'] as const;
export const GL_SIDES = ['debit', 'credit'] as const;
export const CASH_FLOW_TAGS = ['operating', 'investing', 'financing', 'cash'] as const;
export const GL_ACCOUNT_STATUSES = ['active', 'retired'] as const;

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

/** The chart of accounts of one entity. `effectiveTo` is exclusive. `currency` null means NPR only. */
export const glAccounts = appSchema.table(
  'gl_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    type: text('type', { enum: GL_ACCOUNT_TYPES }).notNull(),
    parentId: uuid('parent_id'),
    isPostable: boolean('is_postable').notNull().default(true),
    isControl: boolean('is_control').notNull().default(false),
    normalSide: text('normal_side', { enum: GL_SIDES }).notNull(),
    currency: char('currency', { length: 3 }),
    cashFlowTag: text('cash_flow_tag', { enum: CASH_FLOW_TAGS }),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    effectiveTo: date('effective_to', { mode: 'string' }),
    status: text('status', { enum: GL_ACCOUNT_STATUSES }).notNull().default('active'),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    isExample: boolean('is_example').notNull().default(false),
    signoffId: uuid('signoff_id'),
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('gl_accounts_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    uniqueIndex('gl_accounts_tenant_org_code_unique').on(
      t.tenantId,
      t.organizationId,
      sql`lower(${t.code})`,
    ),
    foreignKey({
      name: 'gl_accounts_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'gl_accounts_parent_fk',
      columns: [t.tenantId, t.organizationId, t.parentId],
      foreignColumns: [t.tenantId, t.organizationId, t.id],
    }),
    foreignKey({
      name: 'gl_accounts_signoff_fk',
      columns: [t.tenantId, t.organizationId, t.signoffId],
      foreignColumns: [
        adviserSignoffs.tenantId,
        adviserSignoffs.organizationId,
        adviserSignoffs.id,
      ],
    }),
    check(
      'gl_accounts_type_check',
      sql`${t.type} in ('asset', 'liability', 'equity', 'income', 'expense')`,
    ),
    check('gl_accounts_normal_side_check', sql`${t.normalSide} in ('debit', 'credit')`),
    check(
      'gl_accounts_cash_flow_tag_check',
      sql`${t.cashFlowTag} in ('operating', 'investing', 'financing', 'cash')`,
    ),
    check('gl_accounts_status_check', sql`${t.status} in ('active', 'retired')`),
    check('gl_accounts_version_check', sql`${t.version} >= 1`),
    check('gl_accounts_code_check', sql`btrim(${t.code}) <> ''`),
    check('gl_accounts_name_check', sql`btrim(${t.name}) <> ''`),
    check(
      'gl_accounts_currency_check',
      sql`${t.currency} IS NULL OR ${t.currency} in ('NPR', 'INR', 'USD')`,
    ),
    check(
      'gl_accounts_period_check',
      sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} > ${t.effectiveFrom}`,
    ),
    check(
      'gl_accounts_retired_at_check',
      sql`(${t.status} = 'retired') = (${t.retiredAt} IS NOT NULL)`,
    ),
    check('gl_accounts_control_check', sql`NOT ${t.isControl} OR ${t.isPostable}`),
  ],
);

/** Which account plays a named role from a date. Append-only: a change is a new row. */
export const glAccountRoles = appSchema.table(
  'gl_account_roles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    roleKey: text('role_key').notNull(),
    glAccountId: uuid('gl_account_id').notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('gl_account_roles_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('gl_account_roles_tenant_org_role_from_unique').on(
      t.tenantId,
      t.organizationId,
      t.roleKey,
      t.effectiveFrom,
    ),
    foreignKey({
      name: 'gl_account_roles_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'gl_account_roles_gl_account_fk',
      columns: [t.tenantId, t.organizationId, t.glAccountId],
      foreignColumns: [glAccounts.tenantId, glAccounts.organizationId, glAccounts.id],
    }),
    foreignKey({
      name: 'gl_account_roles_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('gl_account_roles_tenant_org_account_idx').on(
      t.tenantId,
      t.organizationId,
      t.glAccountId,
    ),
    check('gl_account_roles_role_key_check', sql`${t.roleKey} ~ '^[a-z][a-z0-9_]*$'`),
  ],
);

/** Which account a record of another module posts to. `ownerId` has no foreign key: the owner is elsewhere. */
export const glAccountLinks = appSchema.table(
  'gl_account_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    ownerType: text('owner_type').notNull(),
    ownerId: uuid('owner_id').notNull(),
    purpose: text('purpose').notNull(),
    glAccountId: uuid('gl_account_id').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('gl_account_links_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('gl_account_links_tenant_org_owner_purpose_unique').on(
      t.tenantId,
      t.organizationId,
      t.ownerType,
      t.ownerId,
      t.purpose,
    ),
    foreignKey({
      name: 'gl_account_links_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'gl_account_links_gl_account_fk',
      columns: [t.tenantId, t.organizationId, t.glAccountId],
      foreignColumns: [glAccounts.tenantId, glAccounts.organizationId, glAccounts.id],
    }),
    index('gl_account_links_tenant_org_account_idx').on(
      t.tenantId,
      t.organizationId,
      t.glAccountId,
    ),
    check('gl_account_links_version_check', sql`${t.version} >= 1`),
    check('gl_account_links_owner_type_check', sql`${t.ownerType} ~ '^[a-z][a-z0-9_]*$'`),
    check('gl_account_links_purpose_check', sql`${t.purpose} ~ '^[a-z][a-z0-9_]*$'`),
  ],
);
