import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/payroll/components'],
    controlRoute: 'PATCH /v1/payroll/components/:id',
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      return inBuilderTx(ctx, scope, async (client) => {
        const suffix = randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase();
        const component = await client.query<{ id: string }>(
          `INSERT INTO app.payroll_components
             (tenant_id, organization_id, code, name, kind, calc, sort)
           VALUES ($1, $2, $3, 'Cross tenant component', 'earning', 'fixed', 1)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, `XT${suffix}`],
        );
        const id = component.rows[0]?.id;
        if (id === undefined) throw new Error('no payroll component was written');
        await client.query(
          `INSERT INTO app.payroll_component_versions
             (tenant_id, organization_id, component_id, effective_from, params, is_example, created_by)
           VALUES ($1, $2, $3, '2000-01-01', '{}'::jsonb, false, $4)`,
          [scope.tenantId, scope.organizationId, id, ctx.userA],
        );
        return { id };
      });
    },
    bodies: {
      'PATCH /v1/payroll/components/:id': {
        expectedVersion: 1,
        component: { name: 'Cross tenant component updated' },
      },
      'POST /v1/payroll/components/:id/versions': {
        effectiveFrom: '2200-01-01',
        params: {},
      },
    },
  },
];
