import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/payroll/employees'],
    controlRoute: 'GET /v1/payroll/employees/:id/salary',
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      return inBuilderTx(ctx, scope, async (client) => {
        const suffix = randomUUID();
        const employee = await client.query<{ id: string }>(
          `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, status, created_by)
           VALUES ($1, $2, $3, 'Cross tenant salary employee', 'active', $4) RETURNING id`,
          [scope.tenantId, scope.organizationId, `XTS-${suffix.slice(0, 12)}`, ctx.userA],
        );
        const structure = await client.query<{ id: string }>(
          `INSERT INTO app.salary_structures (tenant_id, organization_id, name, components)
           VALUES ($1, $2, $3, '[]'::jsonb) RETURNING id`,
          [scope.tenantId, scope.organizationId, `Cross tenant salary structure ${suffix}`],
        );
        const id = employee.rows[0]?.id;
        const structureId = structure.rows[0]?.id;
        if (id === undefined || structureId === undefined)
          throw new Error('payroll employee salary fixtures were not written');
        return { id, structureId, componentId: randomUUID() };
      });
    },
    body: (_key, params) => ({
      effectiveFrom: '2200-01-01',
      structureId: params.structureId,
      amounts: [{ componentId: params.componentId, amount: '1.00' }],
      reason: 'Cross-tenant probe',
    }),
  },
];
