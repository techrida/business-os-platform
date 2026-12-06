// app.project_billing_rates (P7 C22, migration 0881): agreed hourly rates of a project, per person or for anyone
// (user_id NULL), in one currency, over an inclusive date range. The no-overlap EXCLUDE constraint lives in SQL only.
import { sql } from 'drizzle-orm';
import {
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';
import { projects } from './projects.js';

export const projectBillingRates = appSchema.table(
  'project_billing_rates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    userId: uuid('user_id'),
    roleLabel: text('role_label'),
    currency: char('currency', { length: 3, enum: ['NPR', 'INR', 'USD'] }).notNull(),
    hourlyRate: numeric('hourly_rate', { precision: 18, scale: 6 }).notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    effectiveTo: date('effective_to', { mode: 'string' }),
    endReason: text('end_reason'),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('project_billing_rates_tenant_id_unique').on(t.tenantId, t.id),
    unique('project_billing_rates_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'project_billing_rates_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'project_billing_rates_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'project_billing_rates_user_fk',
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'project_billing_rates_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('project_billing_rates_currency_check', sql`${t.currency} in ('NPR', 'INR', 'USD')`),
    check('project_billing_rates_hourly_rate_check', sql`${t.hourlyRate} > 0`),
    check(
      'project_billing_rates_dates_check',
      sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    check(
      'project_billing_rates_role_label_check',
      sql`${t.roleLabel} IS NULL OR length(btrim(${t.roleLabel})) BETWEEN 1 AND 120`,
    ),
    check(
      'project_billing_rates_end_reason_check',
      sql`${t.endReason} IS NULL OR length(btrim(${t.endReason})) BETWEEN 1 AND 500`,
    ),
    check('project_billing_rates_version_check', sql`${t.version} >= 1`),
    index('project_billing_rates_tenant_org_project_idx').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
    ),
  ],
);
