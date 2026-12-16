import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/payroll/structures'],
    controlRoute: 'PATCH /v1/payroll/structures/:id',
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      return inBuilderTx(ctx, scope, async (client) => {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO app.salary_structures (tenant_id, organization_id, name, components)
           VALUES ($1, $2, $3, '[]'::jsonb) RETURNING id`,
          [scope.tenantId, scope.organizationId, `Cross tenant structure ${randomUUID()}`],
        );
        const id = rows[0]?.id;
        if (id === undefined) throw new Error('no salary structure was written');
        return { id };
      });
    },
    bodies: {
      'PATCH /v1/payroll/structures/:id': {
        expectedVersion: 1,
        name: 'Cross tenant structure updated',
        components: [],
      },
    },
  },
];
