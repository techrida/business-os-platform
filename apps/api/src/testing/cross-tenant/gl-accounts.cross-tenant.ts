// Record builders of the cross-tenant suite for the chart of accounts routes (P7 unit F04): a postable account of
// tenant A for PATCH /:id and POST /:id/retire, and a pending chart change for POST /config-changes/:id/withdraw.
// Every build gets its own account code, so the suite can build twice per run.
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

const scopeOf = (ctx: Parameters<CrossTenantBuilder['build']>[0]) => ({
  tenantId: ctx.tenantA.tenantId,
  organizationId: ctx.tenantA.organizationId,
});

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/gl/accounts'],
    build: async (ctx) => {
      const scope = scopeOf(ctx);
      return inBuilderTx(ctx, scope, async (client) => {
        const account = await client.query<{ id: string }>(
          `INSERT INTO app.gl_accounts (tenant_id, organization_id, code, name, type, normal_side, effective_from)
           VALUES ($1, $2, $3, 'Cross tenant probe', 'asset', 'debit', '2026-01-01')
           RETURNING id`,
          [scope.tenantId, scope.organizationId, `X${randomUUID().slice(0, 8)}`],
        );
        return { id: account.rows[0]!.id };
      });
    },
    bodies: {
      'PATCH /v1/gl/accounts/:id': { expectedVersion: 1, account: { name: 'Cross tenant probe' } },
      'POST /v1/gl/accounts/:id/retire': { expectedVersion: 1, effectiveTo: '2026-12-31' },
    },
  },
  {
    families: ['/v1/gl/config-changes'],
    build: async (ctx) => {
      const scope = scopeOf(ctx);
      return inBuilderTx(ctx, scope, async (client) => {
        const change = await client.query<{ id: string }>(
          `INSERT INTO app.gl_config_changes (tenant_id, organization_id, kind, payload, summary, requested_by)
           VALUES ($1, $2, 'template_load', '{"kind":"template_load","body":{"template":"default"}}'::jsonb,
                   'Load the default chart of accounts', $3)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, ctx.userA],
        );
        return { id: change.rows[0]!.id };
      });
    },
    bodies: {
      'POST /v1/gl/config-changes/:id/withdraw': { expectedVersion: 1 },
    },
  },
];
