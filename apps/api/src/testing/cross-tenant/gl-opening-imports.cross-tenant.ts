// Record builder for opening import routes (P7 unit F33). The GET control route proves the batch belongs to tenant A.
import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/gl/opening/items/imports'],
    controlRoute: 'GET /v1/gl/opening/items/imports/:id',
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      return inBuilderTx(ctx, scope, async (client) => {
        const result = await client.query<{ id: string }>(
          `INSERT INTO app.opening_item_imports
             (tenant_id, organization_id, status, file_name, row_count, valid_count, error_count, rows, created_by)
           VALUES ($1, $2, 'previewed', 'cross-tenant.csv', 0, 0, 0, '[]'::jsonb, $3)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, ctx.userA],
        );
        return { id: result.rows[0]!.id };
      });
    },
  },
];
