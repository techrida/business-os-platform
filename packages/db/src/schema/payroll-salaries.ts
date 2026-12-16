// Finance schema file, filled by F29 (P7). Created empty by F00 so no later unit edits packages/db/src/index.ts.
// salary_structures and employee_salaries (0595). Not modelled here: the EXCLUDE constraint employee_salaries_no_overlap
// (Drizzle 0.45 has no EXCLUDE; see ledger.ts:7).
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
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { approvalRequests } from './approvals.js';
import { users } from './identity.js';
import { employees } from './people.js';
import { appSchema, organizations, tenants } from './platform.js';

export const SALARY_STRUCTURE_STATUSES = ['active', 'retired'] as const;
export const EMPLOYEE_SALARY_STATUSES = [
  'pending_approval',
  'active',
  'rejected',
  'superseded',
] as const;

export interface SalaryStructureComponent {
  componentId: string;
  defaultAmount?: string;
  formulaOverride?: string;
}
export interface SalaryAmount {
  componentId: string;
  amount: string;
}

/** A named list of payroll components with optional default amounts. */
export const salaryStructures = appSchema.table(
  'salary_structures',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    name: text('name').notNull(),
    components: jsonb('components')
      .$type<SalaryStructureComponent[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    status: text('status', { enum: SALARY_STRUCTURE_STATUSES }).notNull().default('active'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('salary_structures_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    uniqueIndex('salary_structures_tenant_org_name_unique').on(
      t.tenantId,
      t.organizationId,
      sql`lower(${t.name})`,
    ),
    foreignKey({
      name: 'salary_structures_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    check('salary_structures_status_check', sql`${t.status} in ('active', 'retired')`),
    check('salary_structures_version_check', sql`${t.version} >= 1`),
    check('salary_structures_name_check', sql`btrim(${t.name}) <> ''`),
  ],
);

/** One person's salary from a date. Amounts are redacted in audit rows; never copy them into another table. */
export const employeeSalaries = appSchema.table(
  'employee_salaries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    effectiveTo: date('effective_to', { mode: 'string' }),
    structureId: uuid('structure_id').notNull(),
    amounts: jsonb('amounts').$type<SalaryAmount[]>().notNull(),
    status: text('status', { enum: EMPLOYEE_SALARY_STATUSES })
      .notNull()
      .default('pending_approval'),
    approvalRequestId: uuid('approval_request_id'),
    requestedBy: uuid('requested_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('employee_salaries_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'employee_salaries_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'employee_salaries_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'employee_salaries_structure_fk',
      columns: [t.tenantId, t.organizationId, t.structureId],
      foreignColumns: [
        salaryStructures.tenantId,
        salaryStructures.organizationId,
        salaryStructures.id,
      ],
    }),
    foreignKey({
      name: 'employee_salaries_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.approvalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    foreignKey({
      name: 'employee_salaries_requested_by_user_fk',
      columns: [t.tenantId, t.requestedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'employee_salaries_status_check',
      sql`${t.status} in ('pending_approval', 'active', 'rejected', 'superseded')`,
    ),
    check('employee_salaries_version_check', sql`${t.version} >= 1`),
    check(
      'employee_salaries_period_check',
      sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} > ${t.effectiveFrom}`,
    ),
    check('employee_salaries_amounts_check', sql`jsonb_typeof(${t.amounts}) = 'array'`),
    index('employee_salaries_tenant_org_employee_idx').on(
      t.tenantId,
      t.organizationId,
      t.employeeId,
      t.effectiveFrom,
    ),
  ],
);
