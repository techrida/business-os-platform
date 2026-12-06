// Record builder of the cross-tenant suite for the posting rule set routes (P7 unit F06): a draft rule set of tenant
// A, so GET /:id, PUT /:id/rules and POST /:id/submit address a real row. The suite builds twice per run and one
// entity may hold one draft, so an existing draft is reused.
import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/gl/rule-sets'],
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      return inBuilderTx(ctx, scope, async (client) => {
        const existing = await client.query<{ id: string }>(
          `SELECT id FROM app.posting_rule_sets
           WHERE tenant_id = $1 AND organization_id = $2 AND status = 'draft'`,
          [scope.tenantId, scope.organizationId],
        );
        if (existing.rows[0] !== undefined) return { id: existing.rows[0].id };
        const set = await client.query<{ id: string }>(
          `INSERT INTO app.posting_rule_sets (tenant_id, organization_id, version, status, is_example, created_by)
           VALUES ($1, $2,
                   (SELECT coalesce(max(version), 0) + 1 FROM app.posting_rule_sets
                    WHERE tenant_id = $1 AND organization_id = $2),
                   'draft', false, $3)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, ctx.userA],
        );
        return { id: set.rows[0]!.id };
      });
    },
    bodies: {
      'PUT /v1/gl/rule-sets/:id/rules': { expectedVersion: 1, rules: [] },
      'POST /v1/gl/rule-sets/:id/submit': { expectedVersion: 1, effectiveFrom: '2027-01-01' },
    },
  },
];
