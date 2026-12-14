// People lane (P7): people-structure.ts. Filled by H03; tables in plan names/people/tables.md section 3.
// The no-overlap EXCLUDE constraints and the reporting-line guard trigger live in 0380_people_structure.sql only.
import { sql } from 'drizzle-orm';
import {
  boolean,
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

import { departments, users } from './identity.js';
import { employees } from './people.js';
import { appSchema, organizations, tenants } from './platform.js';
import { projects } from './projects.js';

export const POSITION_STATUSES = ['active', 'retired'] as const;
export const MANAGER_ASSIGNMENT_KINDS = ['functional', 'project'] as const;

export const positions = appSchema.table(
  'positions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    title: text('title').notNull(),
    departmentId: uuid('department_id').notNull(),
    grade: text('grade'),
    status: text('status', { enum: POSITION_STATUSES }).notNull().default('active'),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('positions_tenant_id_unique').on(t.tenantId, t.id),
    unique('positions_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'positions_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'positions_department_fk',
      columns: [t.tenantId, t.organizationId, t.departmentId],
      foreignColumns: [departments.tenantId, departments.organizationId, departments.id],
    }),
    foreignKey({
      name: 'positions_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    uniqueIndex('positions_tenant_org_department_active_title_unique')
      .on(t.tenantId, t.organizationId, t.departmentId, sql`lower(btrim(${t.title}))`)
      .where(sql`${t.status} = 'active'`),
    index('positions_tenant_org_department_idx').on(t.tenantId, t.organizationId, t.departmentId),
    check('positions_status_check', sql`${t.status} in ('active', 'retired')`),
    check(
      'positions_retired_at_check',
      sql`(${t.status} = 'retired') = (${t.retiredAt} IS NOT NULL)`,
    ),
    check('positions_title_check', sql`length(btrim(${t.title})) BETWEEN 1 AND 120`),
    check('positions_version_check', sql`${t.version} >= 1`),
  ],
);

export const employeePositionAssignments = appSchema.table(
  'employee_position_assignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    positionId: uuid('position_id').notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    effectiveTo: date('effective_to', { mode: 'string' }),
    isPrimary: boolean('is_primary').notNull().default(true),
    note: text('note'),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('employee_position_assignments_tenant_id_unique').on(t.tenantId, t.id),
    unique('employee_position_assignments_tenant_org_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.id,
    ),
    foreignKey({
      name: 'employee_position_assignments_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'employee_position_assignments_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'employee_position_assignments_position_fk',
      columns: [t.tenantId, t.organizationId, t.positionId],
      foreignColumns: [positions.tenantId, positions.organizationId, positions.id],
    }),
    foreignKey({
      name: 'employee_position_assignments_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('employee_position_assignments_tenant_org_employee_from_idx').on(
      t.tenantId,
      t.organizationId,
      t.employeeId,
      t.effectiveFrom,
    ),
    index('employee_position_assignments_tenant_org_position_idx').on(
      t.tenantId,
      t.organizationId,
      t.positionId,
    ),
    check(
      'employee_position_assignments_dates_check',
      sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    check('employee_position_assignments_version_check', sql`${t.version} >= 1`),
  ],
);

export const employeeManagerAssignments = appSchema.table(
  'employee_manager_assignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    managerEmployeeId: uuid('manager_employee_id').notNull(),
    kind: text('kind', { enum: MANAGER_ASSIGNMENT_KINDS }).notNull(),
    projectId: uuid('project_id'),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    effectiveTo: date('effective_to', { mode: 'string' }),
    endReason: text('end_reason'),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('employee_manager_assignments_tenant_id_unique').on(t.tenantId, t.id),
    unique('employee_manager_assignments_tenant_org_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.id,
    ),
    foreignKey({
      name: 'employee_manager_assignments_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'employee_manager_assignments_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'employee_manager_assignments_manager_employee_fk',
      columns: [t.tenantId, t.organizationId, t.managerEmployeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'employee_manager_assignments_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'employee_manager_assignments_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('employee_manager_assignments_tenant_org_employee_from_idx').on(
      t.tenantId,
      t.organizationId,
      t.employeeId,
      t.effectiveFrom,
    ),
    index('employee_manager_assignments_tenant_org_manager_from_idx')
      .on(t.tenantId, t.organizationId, t.managerEmployeeId, t.effectiveFrom)
      .where(sql`${t.kind} = 'functional'`),
    index('employee_manager_assignments_tenant_org_employee_functional_idx')
      .on(t.tenantId, t.organizationId, t.employeeId, t.effectiveFrom)
      .where(sql`${t.kind} = 'functional'`),
    check('employee_manager_assignments_kind_check', sql`${t.kind} in ('functional', 'project')`),
    check(
      'employee_manager_assignments_project_check',
      sql`(${t.kind} = 'project') = (${t.projectId} IS NOT NULL)`,
    ),
    check(
      'employee_manager_assignments_self_check',
      sql`${t.managerEmployeeId} <> ${t.employeeId}`,
    ),
    check(
      'employee_manager_assignments_dates_check',
      sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    check('employee_manager_assignments_version_check', sql`${t.version} >= 1`),
  ],
);
