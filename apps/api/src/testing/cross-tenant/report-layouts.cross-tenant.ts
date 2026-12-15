import type { CrossTenantBuilder } from './builder';
import { inBuilderTx } from './builder';

let layoutNumber = 0;

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/gl/report-layouts'],
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      const id = await inBuilderTx(ctx, scope, async (client) => {
        const version = ++layoutNumber;
        const result = await client.query<{ id: string }>(
          `INSERT INTO app.report_layouts
             (tenant_id, organization_id, kind, name, version, status, is_example)
           VALUES ($1, $2, 'profit_and_loss', 'Cross tenant probe', $3, 'draft', true)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, version],
        );
        return result.rows[0]!.id;
      });
      return { id };
    },
    bodies: {
      'POST /v1/gl/report-layouts/:id/activate': { expectedVersion: 1 },
      'PUT /v1/gl/report-layouts/:id': {
        expectedVersion: 1,
        name: 'Cross tenant probe',
        lines: [],
      },
    },
  },
];
