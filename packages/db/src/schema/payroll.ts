// Finance schema file, filled by F28 (P7). Created empty by F00 so no later unit edits packages/db/src/index.ts.
// Not modelled here: the EXCLUDE constraint payroll_component_versions_no_overlap (Drizzle 0.45 has no EXCLUDE).
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  integer,
  jsonb,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { adviserSignoffs } from './gl-books.js';
import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';

export const PAYROLL_COMPONENT_KINDS = [
  'earning',
  'deduction',
  'employer_contribution',
  'recovery',
] as const;
export const PAYROLL_COMPONENT_CALCS = ['fixed', 'formula', 'input', 'table'] as const;
export const PAYROLL_COMPONENT_STATUSES = ['active', 'retired'] as const;

export const payrollComponents = appSchema.table(
  'payroll_components',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    kind: text('kind', { enum: PAYROLL_COMPONENT_KINDS }).notNull(),
    calc: text('calc', { enum: PAYROLL_COMPONENT_CALCS }).notNull(),
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'`),
    sort: integer('sort').notNull().default(0),
    status: text('status', { enum: PAYROLL_COMPONENT_STATUSES }).notNull().default('active'),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'payroll_components_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    unique('payroll_components_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    check(
      'payroll_components_kind_check',
      sql`${t.kind} in ('earning', 'deduction', 'employer_contribution', 'recovery')`,
    ),
    check(
      'payroll_components_calc_check',
      sql`${t.calc} in ('fixed', 'formula', 'input', 'table')`,
    ),
    check('payroll_components_status_check', sql`${t.status} in ('active', 'retired')`),
    check('payroll_components_version_check', sql`${t.version} >= 1`),
    check('payroll_components_code_check', sql`${t.code} ~ '^[A-Za-z][A-Za-z0-9_]*$'`),
    check('payroll_components_name_check', sql`btrim(${t.name}) <> ''`),
    check(
      'payroll_components_retired_at_check',
      sql`(${t.status} = 'retired') = (${t.retiredAt} IS NOT NULL)`,
    ),
    uniqueIndex('payroll_components_tenant_org_code_unique').on(
      t.tenantId,
      t.organizationId,
      sql`lower(${t.code})`,
    ),
  ],
);

export const payrollComponentVersions = appSchema.table(
  'payroll_component_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    componentId: uuid('component_id').notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    /** Exclusive. */
    effectiveTo: date('effective_to', { mode: 'string' }),
    formula: text('formula'),
    params: jsonb('params').$type<Record<string, string>>().notNull().default({}),
    isExample: boolean('is_example').notNull().default(true),
    signoffId: uuid('signoff_id'),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'payroll_component_versions_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    unique('payroll_component_versions_tenant_org_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.id,
    ),
    foreignKey({
      name: 'payroll_component_versions_component_fk',
      columns: [t.tenantId, t.organizationId, t.componentId],
      foreignColumns: [
        payrollComponents.tenantId,
        payrollComponents.organizationId,
        payrollComponents.id,
      ],
    }),
    foreignKey({
      name: 'payroll_component_versions_signoff_fk',
      columns: [t.tenantId, t.organizationId, t.signoffId],
      foreignColumns: [
        adviserSignoffs.tenantId,
        adviserSignoffs.organizationId,
        adviserSignoffs.id,
      ],
    }),
    foreignKey({
      name: 'payroll_component_versions_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'payroll_component_versions_period_check',
      sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} > ${t.effectiveFrom}`,
    ),
  ],
);

/** One band as stored: money and percent as decimal strings; `to` is null on the last band. */
export interface PayrollBandRow {
  from: string;
  to: string | null;
  rate: string;
  fixed: string;
}

export const payrollTables = appSchema.table(
  'payroll_tables',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    key: text('key').notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    effectiveTo: date('effective_to', { mode: 'string' }),
    dimension: jsonb('dimension').$type<Record<string, string>>().notNull().default({}),
    rows: jsonb('rows').$type<PayrollBandRow[]>().notNull().default([]),
    isExample: boolean('is_example').notNull().default(true),
    signoffId: uuid('signoff_id'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'payroll_tables_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    unique('payroll_tables_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'payroll_tables_signoff_fk',
      columns: [t.tenantId, t.organizationId, t.signoffId],
      foreignColumns: [
        adviserSignoffs.tenantId,
        adviserSignoffs.organizationId,
        adviserSignoffs.id,
      ],
    }),
    check('payroll_tables_version_check', sql`${t.version} >= 1`),
    unique('payroll_tables_tenant_org_key_dimension_from_unique').on(
      t.tenantId,
      t.organizationId,
      t.key,
      t.dimension,
      t.effectiveFrom,
    ),
    check('payroll_tables_key_check', sql`${t.key} ~ '^[a-z][a-z0-9_]*$'`),
    check(
      'payroll_tables_period_check',
      sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} > ${t.effectiveFrom}`,
    ),
    check('payroll_tables_rows_check', sql`jsonb_typeof(${t.rows}) = 'array'`),
  ],
);
