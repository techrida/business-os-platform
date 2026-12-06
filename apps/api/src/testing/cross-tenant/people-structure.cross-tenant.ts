// Record builders of the cross-tenant suite for the structure routes (P7 unit H03): positions, and the end routes
// of an employee's dated position and manager rows. The other new employee routes (/v1/employees/:id/positions,
// /managers, /line-manager) fall in the '/v1/employees' family of employees.cross-tenant.ts.
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder, type CrossTenantContext } from './builder';

/** The client inBuilderTx hands its callback (this file may not import pg: eslint.config.mjs). */
type PoolClient = Parameters<Parameters<typeof inBuilderTx>[2]>[0];

const END_BODY = { expectedVersion: 1, effectiveTo: '2026-12-31' };

async function one(client: PoolClient, text: string, values: unknown[]): Promise<string> {
  const { rows } = await client.query<{ id: string }>(text, values);
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('cross-tenant: nothing was written');
  return id;
}

/** A department, a position, two employees, a primary position row and a functional manager row in tenant A. */
function buildStructure(ctx: CrossTenantContext) {
  const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
  const tag = randomUUID().slice(0, 8);
  return inBuilderTx(ctx, scope, async (client) => {
    const base = [scope.tenantId, scope.organizationId];
    const departmentId = await one(
      client,
      `INSERT INTO app.departments (tenant_id, organization_id, name) VALUES ($1, $2, $3) RETURNING id`,
      [...base, `XT dept ${tag}`],
    );
    const positionId = await one(
      client,
      `INSERT INTO app.positions (tenant_id, organization_id, title, department_id, created_by)
       VALUES ($1, $2, 'Cross tenant probe', $3, $4) RETURNING id`,
      [...base, departmentId, ctx.userA],
    );
    const employee = (no: string) =>
      one(
        client,
        `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, employment_type, created_by)
         VALUES ($1, $2, $3, 'Cross tenant probe', 'permanent', $4) RETURNING id`,
        [...base, no, ctx.userA],
      );
    const employeeId = await employee(`XT-${tag}-E`);
    const managerId = await employee(`XT-${tag}-M`);
    const positionRowId = await one(
      client,
      `INSERT INTO app.employee_position_assignments
         (tenant_id, organization_id, employee_id, position_id, effective_from, created_by)
       VALUES ($1, $2, $3, $4, '2026-01-01', $5) RETURNING id`,
      [...base, employeeId, positionId, ctx.userA],
    );
    const managerRowId = await one(
      client,
      `INSERT INTO app.employee_manager_assignments
         (tenant_id, organization_id, employee_id, manager_employee_id, kind, effective_from, created_by)
       VALUES ($1, $2, $3, $4, 'functional', '2026-01-01', $5) RETURNING id`,
      [...base, employeeId, managerId, ctx.userA],
    );
    return { positionId, employeeId, positionRowId, managerRowId };
  });
}

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/positions'],
    build: async (ctx) => ({ id: (await buildStructure(ctx)).positionId }),
    bodies: {
      'PATCH /v1/positions/:id': { expectedVersion: 1, position: { grade: 'G1' } },
      'POST /v1/positions/:id/retire': { expectedVersion: 1 },
    },
  },
  {
    families: ['/v1/employees/:id/positions'],
    build: async (ctx) => {
      const built = await buildStructure(ctx);
      return { id: built.employeeId, assignmentId: built.positionRowId };
    },
    bodies: { 'POST /v1/employees/:id/positions/:assignmentId/end': END_BODY },
  },
  {
    families: ['/v1/employees/:id/managers'],
    build: async (ctx) => {
      const built = await buildStructure(ctx);
      return { id: built.employeeId, assignmentId: built.managerRowId };
    },
    bodies: { 'POST /v1/employees/:id/managers/:assignmentId/end': END_BODY },
  },
];
