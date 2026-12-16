// Record builder for the inventory CSV import routes (P7 unit S38). The batch id is tenant scoped.
import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/inventory/imports'],
    controlRoute: 'GET /v1/inventory/imports/:id',
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      return inBuilderTx(ctx, scope, async (client) => {
        const result = await client.query<{ id: string }>(
          `INSERT INTO app.stock_import_batches
             (tenant_id, organization_id, kind, status, file_name, row_count, valid_count, created_count,
              duplicate_count, error_count, rows, created_by)
           VALUES ($1, $2, 'items', 'previewed', 'cross-tenant.csv', 0, 0, 0, 0, 0, '[]'::jsonb, $3)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, ctx.userA],
        );
        return { id: result.rows[0]!.id };
      });
    },
  },
];
