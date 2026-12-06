// Record builder of the cross-tenant suite for the API client routes (X-S08 section 16): one active client of
// tenant A with its own hidden machine user (a client and its user are one-to-one), so every build is a fresh client
// and tenant A's revoke on the control route succeeds.
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/api-clients'],
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      return inBuilderTx(ctx, scope, async (client) => {
        const userId = randomUUID();
        await client.query(
          `INSERT INTO app.users (id, tenant_id, idp_org_id, zitadel_user_id, display_name, status, hidden_reason)
           VALUES ($1, $2, $3, $4, 'Cross tenant probe', 'active', 'service_account')`,
          [userId, scope.tenantId, ctx.tenantA.idpOrgId, 'machine-xt-' + randomUUID()],
        );
        const row = await client.query<{ id: string }>(
          `INSERT INTO app.api_clients (tenant_id, organization_id, user_id, name, permission_keys, created_by)
           VALUES ($1, $2, $3, 'Cross tenant probe', '{}', $4)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, userId, ctx.userA],
        );
        const id = row.rows[0]?.id;
        if (id === undefined) throw new Error('no API client was written');
        return { id };
      });
    },
  },
];
